import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { db, resetDb, makeUser, makeTontine, expectDomainError } from "./helpers";
import { isFictivePhone } from "../src/lib/phone";
import { addMember, createTontine } from "../src/server/tontine/setup";
import { setManualOrder } from "../src/server/tontine/ordering";
import { activateTontine } from "../src/server/tontine/activation";
import { planReminders } from "../src/server/tontine/reminders";
import { applyDuePenalties } from "../src/server/tontine/penalties";
import { loginWithPin, registerAccount, issueAccessCode, type CredentialPort } from "../src/server/accounts";
import { resolveIncarnation } from "../src/server/simulation/incarnation";
import { clockOfTontine } from "../src/server/simulation/clock";
import {
  MAX_SIMULATIONS, advanceClock, createSimulation, deleteSimulation, nextEvent, payCurrentCycle, payoutCurrentCycle, playRemainingCycles,
} from "../src/server/simulation/service";

process.env.SIMULATION_ENABLED = "true";
process.env.PIN_PEPPER = "test-pepper-0123456789-0123456789-abcdef-xyz";

before(resetDb);
after(() => db.$disconnect());

const NOW = new Date("2030-01-10T10:00:00Z"); // première échéance simulée : 2030-01-20 à 23:59 (Libreville) = 22:59Z
const DUE1 = new Date("2030-01-20T22:59:00.000Z");
const DAY = 86_400_000;

async function makeAdmin(name = "Admin Test") {
  const u = await makeUser(name);
  return db.user.update({ where: { id: u.id }, data: { platformRole: "ADMIN" } });
}
const base = (ownerId: string, o: Record<string, unknown> = {}) => ({
  ownerId, name: "Tontine démo", memberCount: 4, amount: 25000, frequency: "MONTHLY" as const, payoutMode: "MANUAL" as const,
  beneficiaryContributes: true, penaltyAmount: 0, penaltyGraceDays: 0, activate: true, firstDueInDays: 10, now: NOW, ...o,
});
const ids = (r: { simulationId: string; tontineId: string }, ownerId: string) => ({ ownerId, simulationId: r.simulationId, tontineId: r.tontineId });
const validatedSum = async (cycleId: string) =>
  (await db.paymentDeclaration.aggregate({ where: { status: "VALIDATED", contribution: { cycleId } }, _sum: { amount: true } }))._sum.amount ?? 0;

test("numéros fictifs : plage +241 00 réservée", () => {
  assert.equal(isFictivePhone("+24100123456"), true);
  assert.equal(isFictivePhone("+24177123456"), false);
  assert.equal(isFictivePhone("+2410012345"), false);
  assert.equal(isFictivePhone("+3310012345678"), false);
});

test("création : personnages fictifs sans accès, tontine rattachée à la simulation, active, horloge initialisée", async () => {
  const admin = await makeAdmin();
  const r = await createSimulation(db, base(admin.id));
  const sim = await db.simulation.findUniqueOrThrow({
    where: { id: r.simulationId },
    include: { users: true, tontines: { include: { cycles: { orderBy: { cycleNumber: "asc" } }, members: true } } },
  });
  assert.equal(sim.simulatedNow.toISOString(), NOW.toISOString());
  assert.equal(sim.users.length, 4);
  assert.ok(sim.users.every((u) => isFictivePhone(u.phoneNumber) && u.pinSetAt === null && u.platformRole === "USER"));
  assert.equal(new Set(sim.users.map((u) => u.name.split(" ")[0])).size, 4, "prénoms distincts");
  const t = sim.tontines[0];
  assert.equal(sim.tontines.length, 1);
  assert.equal(t.status, "ACTIVE");
  assert.equal(t.cycles.length, 4);
  assert.equal(t.cycles[0].status, "COLLECTING");
  assert.equal(t.cycles[0].dueDate.toISOString(), DUE1.toISOString());
  assert.equal(t.members.filter((m) => m.role === "PRESIDENT").length, 1);
  assert.equal(t.members.filter((m) => m.role === "TREASURER").length, 1);
  assert.ok(!t.members.some((m) => m.userId === admin.id), "l'opérateur n'est jamais membre d'une tontine fictive");
});

test("création refusée : non-administrateur, interrupteur coupé, bornes, plafond de simulations", async () => {
  const admin = await makeAdmin();
  const plain = await makeUser("Simple Membre");
  await expectDomainError(createSimulation(db, base(plain.id)), "FORBIDDEN");
  process.env.SIMULATION_ENABLED = "false";
  try { await expectDomainError(createSimulation(db, base(admin.id)), "SIMULATION_DISABLED"); } finally { process.env.SIMULATION_ENABLED = "true"; }
  await expectDomainError(createSimulation(db, base(admin.id, { memberCount: 2 })), "INVALID_MEMBER_COUNT");
  await expectDomainError(createSimulation(db, base(admin.id, { amount: 0 })), "INVALID_AMOUNT");
  assert.equal(await db.simulation.count({ where: { ownerId: admin.id } }), 0, "un échec ne laisse aucun bac à sable à moitié construit");
  assert.equal(await db.user.count({ where: { simulation: { ownerId: admin.id } } }), 0);
  for (let i = 0; i < MAX_SIMULATIONS; i++) await createSimulation(db, base(admin.id, { memberCount: 3, activate: false }));
  await expectDomainError(createSimulation(db, base(admin.id, { memberCount: 3 })), "TOO_MANY_SIMULATIONS");
});

test("étanchéité : numéros, comptes et codes d'accès ne passent pas d'un monde à l'autre", async () => {
  const admin = await makeAdmin();
  const r = await createSimulation(db, base(admin.id, { memberCount: 3, activate: false })); // en préparation
  const persona = await db.user.findFirstOrThrow({ where: { simulationId: r.simulationId } });
  const president = await db.tontineMember.findFirstOrThrow({ where: { tontineId: r.tontineId, role: "PRESIDENT" } });
  const real = await makeTontine({ n: 3 });
  const stranger = await makeUser("Vrai Compte");

  // Une tontine fictive n'accepte que des numéros fictifs ; une vraie tontine n'accepte jamais un numéro fictif.
  await expectDomainError(addMember(db, { tontineId: r.tontineId, actorUserId: president.userId, name: "Vrai Humain", phone: "+24177999911" }), "SIMULATION_MISMATCH");
  await expectDomainError(addMember(db, { tontineId: r.tontineId, actorUserId: president.userId, name: "Vrai Compte", phone: stranger.phoneNumber }), "SIMULATION_MISMATCH");
  await expectDomainError(addMember(db, { tontineId: real.t.id, actorUserId: real.president.id, name: "Faux Humain", phone: persona.phoneNumber }), "SIMULATION_MISMATCH");
  await expectDomainError(addMember(db, { tontineId: real.t.id, actorUserId: real.president.id, name: "Faux Humain", phone: "+24100555555" }), "SIMULATION_MISMATCH");
  // Un numéro fictif neuf, ajouté dans la démonstration, devient un personnage de cette simulation.
  await addMember(db, { tontineId: r.tontineId, actorUserId: president.userId, name: "Nouveau Fictif", phone: "+24100555556" });
  assert.equal((await db.user.findUniqueOrThrow({ where: { phoneNumber: "+24100555556" } })).simulationId, r.simulationId);

  // Un personnage ne se connecte pas, ne s'inscrit pas, ne reçoit aucun code.
  await expectDomainError(loginWithPin(db, async () => true, { phone: persona.phoneNumber, pin: "2468", now: NOW }), "BAD_CREDENTIALS");
  const port: CredentialPort = { async setPassword() {} };
  await expectDomainError(registerAccount(db, port, { name: "Pirate Fictif", phone: "+24100777777", pin: "2468", now: NOW }), "INVALID_PHONE");
  await expectDomainError(issueAccessCode(db, { actorUserId: admin.id, targetUserId: persona.id, now: NOW }), "SIMULATION_NO_CODE");

  // Une tontine créée par un personnage reste dans sa simulation.
  const t = await createTontine(db, { actorUserId: persona.id, name: "Autre tontine", contributionAmount: 1000, frequency: "MONTHLY", startDate: "2030-03-01", payoutMode: "DRAW", beneficiaryContributes: true, penaltyAmount: 0, penaltyGraceDays: 0 });
  assert.equal(t.simulationId, r.simulationId);
});

test("incarnation : seul le propriétaire administrateur, et seulement sur ses propres personnages", async () => {
  const admin = await makeAdmin();
  const other = await makeAdmin("Autre Admin");
  const plain = await makeUser("Simple");
  const r = await createSimulation(db, base(admin.id));
  const persona = await db.user.findFirstOrThrow({ where: { simulationId: r.simulationId } });
  assert.equal((await resolveIncarnation(db, admin.id, persona.id))?.id, persona.id);
  assert.equal(await resolveIncarnation(db, other.id, persona.id), null, "autre administrateur");
  assert.equal(await resolveIncarnation(db, plain.id, persona.id), null, "simple utilisateur");
  assert.equal(await resolveIncarnation(db, admin.id, plain.id), null, "un vrai compte ne s'incarne pas");
  assert.equal(await resolveIncarnation(db, admin.id, admin.id), null);
  assert.equal(await resolveIncarnation(db, admin.id, "identifiant-forge"), null);
  assert.equal(await resolveIncarnation(db, admin.id, undefined), null);
  process.env.SIMULATION_ENABLED = "false";
  try { assert.equal(await resolveIncarnation(db, admin.id, persona.id), null, "interrupteur coupé"); } finally { process.env.SIMULATION_ENABLED = "true"; }
});

test("isolation du temps : l'horloge d'une simulation ne touche jamais le réel, le cron réel ne touche jamais la simulation", async () => {
  // Une vraie tontine, échéance le 31 janvier 2030, pénalité de 500 FCFA.
  const real = await makeTontine({ n: 3, startDate: "2030-01-31", penaltyAmount: 500, penaltyGraceDays: 0 });
  await setManualOrder(db, { tontineId: real.t.id, actorUserId: real.treasurer.id, orderedMemberIds: real.t.members.map((m) => m.id) });
  await activateTontine(db, { tontineId: real.t.id, actorUserId: real.president.id, now: new Date("2029-12-01T10:00:00Z") });

  const admin = await makeAdmin();
  const r = await createSimulation(db, base(admin.id, { penaltyAmount: 1000 }));
  const FAR = new Date("2030-02-05T11:00:00Z"); // la vraie tontine serait alors en retard de 5 jours

  await advanceClock(db, { ownerId: admin.id, simulationId: r.simulationId, target: { to: FAR } });
  const simReminders = await db.reminder.count({ where: { cycle: { tontine: { simulationId: r.simulationId } } } });
  const simPenalties = await db.contribution.count({ where: { cycle: { tontineId: r.tontineId }, penaltyAppliedAt: { not: null } } });
  assert.ok(simReminders > 0, "la simulation a ses relances");
  assert.equal(simPenalties, 4, "la simulation a ses pénalités");
  assert.equal(await db.reminder.count({ where: { cycle: { tontineId: real.t.id } } }), 0, "aucune relance réelle");
  assert.equal(await db.contribution.count({ where: { cycle: { tontineId: real.t.id }, penaltyAppliedAt: { not: null } } }), 0, "aucune pénalité réelle");

  // Le cron de production, à la même date, ne touche que le réel.
  const realRun = await planReminders(db, FAR);
  const realPenalties = await applyDuePenalties(db, FAR);
  assert.ok(realRun.created > 0);
  assert.equal(realPenalties.applied, 3);
  assert.equal(await db.reminder.count({ where: { cycle: { tontine: { simulationId: r.simulationId } } } }), simReminders, "relances de la simulation inchangées");
  assert.equal(await db.contribution.count({ where: { cycle: { tontineId: r.tontineId }, penaltyAppliedAt: { not: null } } }), simPenalties);

  // Chaque tontine lit sa propre horloge.
  assert.equal((await clockOfTontine(db, r.tontineId)).now.toISOString(), FAR.toISOString());
  assert.ok(Math.abs((await clockOfTontine(db, real.t.id)).now.getTime() - Date.now()) < 5000);
});

test("horloge : jamais en arrière, bornée, réservée au propriétaire", async () => {
  const admin = await makeAdmin();
  const other = await makeAdmin("Autre Admin");
  const r = await createSimulation(db, base(admin.id));
  const go = (target: Parameters<typeof advanceClock>[1]["target"], who = admin.id) => advanceClock(db, { ownerId: who, simulationId: r.simulationId, target });
  const a = await go({ days: 5 });
  assert.equal(a.now.toISOString(), new Date(NOW.getTime() + 5 * DAY).toISOString());
  await expectDomainError(go({ to: NOW }), "CLOCK_BACKWARDS");
  await expectDomainError(go({ to: a.now }), "CLOCK_BACKWARDS");
  await expectDomainError(go({ days: 0 }), "INVALID_DATE");
  await expectDomainError(go({ to: new Date("2040-01-01T00:00:00Z") }), "CLOCK_TOO_FAR");
  await expectDomainError(go({ to: new Date("pas une date") }), "INVALID_DATE");
  await expectDomainError(go({ days: 1 }, other.id), "NOT_FOUND");
  const sim = await db.simulation.findUniqueOrThrow({ where: { id: r.simulationId } });
  assert.equal(sim.simulatedNow.toISOString(), a.now.toISOString(), "les refus ne déplacent pas l'horloge");
});

test("prochain événement : veille d'échéance, retard, puis relances J+1 et J+3, aux dates exactes", async () => {
  const admin = await makeAdmin();
  const r = await createSimulation(db, base(admin.id));
  const expected = [
    { at: new Date(DUE1.getTime() - DAY), has: "échéance demain" },
    { at: new Date(DUE1.getTime() + 60_000), has: "dépassée" },
    { at: new Date(DUE1.getTime() + DAY), has: "J+1" },
    { at: new Date(DUE1.getTime() + 3 * DAY), has: "J+3" },
  ];
  for (const e of expected) {
    const ev = await nextEvent(db, r.simulationId);
    assert.ok(ev, "un événement à venir");
    assert.equal(ev.at.toISOString(), e.at.toISOString());
    assert.ok(ev.label.includes(e.has), ev.label);
    const out = await advanceClock(db, { ownerId: admin.id, simulationId: r.simulationId, target: { nextEvent: true } });
    assert.equal(out.now.toISOString(), e.at.toISOString());
  }
  const kinds = await db.reminder.findMany({ where: { cycle: { tontineId: r.tontineId, cycleNumber: 1 } }, select: { kind: true, sequence: true, status: true } });
  assert.ok(kinds.some((k) => k.kind === "DUE_SOON"));
  assert.ok(kinds.some((k) => k.kind === "OVERDUE" && k.sequence === 2 && k.status === "QUEUED"), "palier J+3 atteint = deuxième palier");
});

test("scénario pas à pas : un retard, remise incomplète tracée, tour suivant ouvert, totaux recalculés", async () => {
  const admin = await makeAdmin();
  const r = await createSimulation(db, base(admin.id)); // 4 membres x 25 000
  const p = await payCurrentCycle(db, { ...ids(r, admin.id), unpaid: 1 });
  assert.deepEqual([p.paid, p.unpaid], [3, 1]);
  const c1 = await db.cycle.findFirstOrThrow({ where: { tontineId: r.tontineId, cycleNumber: 1 } });
  assert.equal(c1.totalCollected, 75000);
  assert.equal(await validatedSum(c1.id), 75000, "total du tour = somme indépendante des paiements validés");
  const out = await payoutCurrentCycle(db, ids(r, admin.id));
  assert.equal(out.shortfall, 25000);
  const c1b = await db.cycle.findFirstOrThrow({ where: { tontineId: r.tontineId, cycleNumber: 1 } });
  assert.equal(c1b.status, "PAID_OUT");
  assert.equal(c1b.payoutAmount, 75000);
  assert.equal((await db.cycle.findFirstOrThrow({ where: { tontineId: r.tontineId, cycleNumber: 2 } })).status, "COLLECTING");
  await expectDomainError(payoutCurrentCycle(db, ids(r, admin.id)), "NOTHING_COLLECTED");
  // Le trésorier valide les autres, le président valide le trésorier : aucune auto-validation.
  const decl = await db.paymentDeclaration.findMany({ where: { contribution: { cycleId: c1.id } }, include: { contribution: { include: { member: true } } } });
  assert.ok(decl.every((d) => d.status === "VALIDATED" && d.reviewedById !== d.contribution.member.userId));
});

test("film complet : toute la tontine se joue, chaque tour collecte et remet exactement n x cotisation", async () => {
  const admin = await makeAdmin();
  const n = 5;
  const r = await createSimulation(db, base(admin.id, { memberCount: n, payoutMode: "DRAW" }));
  const out = await playRemainingCycles(db, ids(r, admin.id));
  assert.equal(out.played, n);
  assert.equal((await db.tontine.findUniqueOrThrow({ where: { id: r.tontineId } })).status, "COMPLETED");
  const cycles = await db.cycle.findMany({ where: { tontineId: r.tontineId }, orderBy: { cycleNumber: "asc" } });
  assert.equal(cycles.length, n);
  let grand = 0;
  for (const c of cycles) {
    assert.equal(c.status, "PAID_OUT");
    assert.equal(c.totalCollected, n * 25000);
    assert.equal(c.payoutAmount, n * 25000);
    assert.equal(await validatedSum(c.id), n * 25000);
    grand += c.payoutAmount!;
  }
  assert.equal(grand, n * n * 25000);
  assert.equal(await db.reminder.count({ where: { cycle: { tontineId: r.tontineId }, kind: "OVERDUE" } }), 0, "tout le monde a payé avant l'échéance");
  const sim = await db.simulation.findUniqueOrThrow({ where: { id: r.simulationId } });
  assert.equal(sim.simulatedNow.toISOString(), new Date(cycles[n - 1].dueDate.getTime() - 2 * 3_600_000).toISOString());
});

test("suppression : efface la simulation et rien d'autre ; refuse si un compte réel s'y est glissé", async () => {
  const admin = await makeAdmin();
  const other = await makeAdmin("Autre Admin");
  const a = await createSimulation(db, base(admin.id));
  const b = await createSimulation(db, base(admin.id, { name: "Seconde" }));
  await payCurrentCycle(db, ids(a, admin.id));
  const real = await makeTontine({ n: 3 });
  const realCounts = async () => ({
    users: await db.user.count({ where: { simulationId: null } }),
    tontines: await db.tontine.count({ where: { simulationId: null } }),
    members: await db.tontineMember.count({ where: { tontineId: real.t.id } }),
    audits: await db.auditLog.count({ where: { tontine: { simulationId: null } } }),
  });
  const before = await realCounts();
  const bUsers = await db.user.count({ where: { simulationId: b.simulationId } });

  await expectDomainError(deleteSimulation(db, { ownerId: other.id, simulationId: a.simulationId }), "NOT_FOUND");
  await deleteSimulation(db, { ownerId: admin.id, simulationId: a.simulationId });
  assert.equal(await db.simulation.count({ where: { id: a.simulationId } }), 0);
  assert.equal(await db.user.count({ where: { simulationId: a.simulationId } }), 0);
  assert.equal(await db.tontine.count({ where: { id: a.tontineId } }), 0);
  assert.equal(await db.cycle.count({ where: { tontineId: a.tontineId } }), 0);
  assert.equal(await db.paymentDeclaration.count({ where: { contribution: { cycle: { tontineId: a.tontineId } } } }), 0);
  assert.deepEqual(await realCounts(), before, "les données réelles sont intactes");
  assert.equal(await db.user.count({ where: { simulationId: b.simulationId } }), bUsers, "l'autre simulation est intacte");

  // Garde-fou : un compte réel membre d'une tontine de simulation bloque la suppression.
  const intruder = await makeUser("Intrus Réel");
  await db.tontineMember.create({ data: { tontineId: b.tontineId, userId: intruder.id, role: "MEMBER" } });
  await expectDomainError(deleteSimulation(db, { ownerId: admin.id, simulationId: b.simulationId }), "PURGE_REFUSED");
  assert.equal(await db.tontine.count({ where: { id: b.tontineId } }), 1, "rien n'a été supprimé");
});
