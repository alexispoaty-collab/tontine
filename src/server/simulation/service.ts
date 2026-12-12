import { randomBytes } from "node:crypto";
import type { Frequency, PayoutMode } from "../../generated/prisma/client";
import type { Db } from "../db-types";
import { DomainError } from "../errors";
import { tempEmailFor } from "../../lib/phone";
import { todayIso } from "../../lib/format";
import { addDays } from "../tontine/dates";
import { createTontine, addMember, setTreasurer } from "../tontine/setup";
import { setManualOrder } from "../tontine/ordering";
import { activateTontine } from "../tontine/activation";
import { declarePayment, reviewDeclaration } from "../tontine/payments";
import { declarePayout, confirmPayout } from "../tontine/payout";
import { applyDuePenalties } from "../tontine/penalties";
import { planReminders, OVERDUE_MILESTONES_DAYS } from "../tontine/reminders";
import { LEDGER_TX } from "../tontine/ledger";
import { assertOperator, assertOwner } from "./operator";
import { candidatePhones, fictiveNames } from "./names";

// =============================================================================
// Mode démonstration : bac à sable avec horloge propre.
//
// Règles d'étanchéité (voir aussi simulation/scope.ts, clock.ts et les gardes de setup.ts / accounts.ts) :
//  - une simulation possède ses personnages (user.simulationId) et ses tontines (tontine.simulationId) ;
//  - son horloge (simulation.simulatedNow) n'avance que sur ordre de l'opérateur, jamais en arrière ;
//  - tout ce qui suit passe par les VRAIES fonctions métier (paiement, validation, remise, confirmation) :
//    une démonstration exerce le code de production, elle ne le contourne pas ;
//  - le cron de production et la purge ne regardent que leur périmètre (simulationId).
// =============================================================================

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const MIN_MEMBERS = 3;
export const MAX_MEMBERS = 12;
export const MAX_SIMULATIONS = 5; // par opérateur : au-delà, supprimer d'abord
const MAX_AHEAD_MS = 5 * 365 * DAY; // l'horloge ne dépasse jamais 5 ans après la création de la simulation

const cleanName = (n: string) => n.trim().replace(/\s+/g, " ");
const simReference = () => `SIM${randomBytes(6).toString("hex").toUpperCase()}`; // unique : jamais confondu avec un vrai SMS

// -----------------------------------------------------------------------------
// Création
// -----------------------------------------------------------------------------
export type CreateSimulationInput = {
  ownerId: string; name: string; memberCount: number; amount: number; frequency: Frequency; payoutMode: PayoutMode;
  beneficiaryContributes: boolean; penaltyAmount: number; penaltyGraceDays: number;
  activate: boolean; // false : la tontine reste en préparation (pour montrer l'ajout de membres, l'ordre et l'activation)
  firstDueInDays: number; // première échéance dans N jours (à partir de la date simulée)
  now?: Date;
};

async function freshPhones(db: Db, n: number) {
  for (;;) {
    const phones = candidatePhones(n);
    if ((await db.user.count({ where: { phoneNumber: { in: phones } } })) === 0) return phones;
  }
}

export async function createSimulation(db: Db, i: CreateSimulationInput) {
  await assertOperator(db, i.ownerId);
  const now = i.now ?? new Date();
  const name = cleanName(i.name);
  if (name.length < 2 || name.length > 100) throw new DomainError("INVALID_NAME", "Donnez un nom à la simulation (2 à 100 caractères).");
  if (!Number.isInteger(i.memberCount) || i.memberCount < MIN_MEMBERS || i.memberCount > MAX_MEMBERS) {
    throw new DomainError("INVALID_MEMBER_COUNT", `Le nombre de membres doit être compris entre ${MIN_MEMBERS} et ${MAX_MEMBERS}.`);
  }
  if (!Number.isInteger(i.firstDueInDays) || i.firstDueInDays < 1 || i.firstDueInDays > 90) {
    throw new DomainError("INVALID_DATE", "La première échéance doit tomber dans 1 à 90 jours.");
  }
  if ((await db.simulation.count({ where: { ownerId: i.ownerId } })) >= MAX_SIMULATIONS) {
    throw new DomainError("TOO_MANY_SIMULATIONS", `Vous avez déjà ${MAX_SIMULATIONS} simulations. Supprimez-en une avant d'en créer une autre.`);
  }

  const sim = await db.simulation.create({ data: { name, ownerId: i.ownerId, simulatedNow: now } });
  try {
    const names = fictiveNames(i.memberCount);
    const phones = await freshPhones(db, i.memberCount);
    const users = [];
    for (const [k, n] of names.entries()) {
      users.push(await db.user.create({ data: { name: n, phoneNumber: phones[k], email: tempEmailFor(phones[k]), simulationId: sim.id } }));
    }
    const [president, treasurer] = users;

    // Les vraies fonctions métier : le président crée la tontine (elle hérite de la simulation), ajoute les membres, désigne le trésorier.
    const tontine = await createTontine(db, {
      actorUserId: president.id, name, contributionAmount: i.amount, frequency: i.frequency,
      startDate: todayIso(addDays(now, i.firstDueInDays)), payoutMode: i.payoutMode,
      beneficiaryContributes: i.beneficiaryContributes, penaltyAmount: i.penaltyAmount, penaltyGraceDays: i.penaltyGraceDays,
    });
    const presidentMember = await db.tontineMember.findFirstOrThrow({ where: { tontineId: tontine.id, userId: president.id } });
    const memberIds = [presidentMember.id];
    for (const u of users.slice(1)) {
      const m = await addMember(db, { tontineId: tontine.id, actorUserId: president.id, name: u.name, phone: u.phoneNumber });
      memberIds.push(m.id);
    }
    await setTreasurer(db, { tontineId: tontine.id, actorUserId: president.id, memberId: memberIds[1] });
    if (i.activate) {
      if (i.payoutMode === "MANUAL") await setManualOrder(db, { tontineId: tontine.id, actorUserId: treasurer.id, orderedMemberIds: memberIds });
      await activateTontine(db, { tontineId: tontine.id, actorUserId: president.id, now });
    }
    return { simulationId: sim.id, tontineId: tontine.id };
  } catch (e) {
    await purgeSimulation(db, sim.id).catch(() => {}); // pas de bac à sable à moitié construit
    throw e;
  }
}

// -----------------------------------------------------------------------------
// Horloge
// -----------------------------------------------------------------------------
export type SimEvent = { at: Date; label: string };

// Prochain instant où l'application fait quelque chose de visible : relances, retard, pénalités.
// Reprend exactement les seuils de planReminders et d'applyDuePenalties.
export async function nextEvent(db: Db, simulationId: string): Promise<SimEvent | null> {
  const sim = await db.simulation.findUnique({ where: { id: simulationId }, select: { simulatedNow: true } });
  if (!sim) return null;
  const now = sim.simulatedNow.getTime();
  const tontines = await db.tontine.findMany({
    where: { simulationId, status: "ACTIVE" },
    select: {
      penaltyAmount: true, penaltyGraceDays: true,
      cycles: { select: { cycleNumber: true, dueDate: true, status: true, payoutDeclaredAt: true, contributions: { select: { status: true } } } },
    },
  });
  const events: { at: number; label: string }[] = [];
  for (const t of tontines) {
    for (const c of t.cycles) {
      const due = c.dueDate.getTime();
      if (c.contributions.some((x) => x.status !== "PAID")) {
        events.push({ at: due - DAY, label: `relance « échéance demain » du tour ${c.cycleNumber}` });
        events.push({ at: due + MINUTE, label: `échéance du tour ${c.cycleNumber} dépassée, cotisations en retard` });
        for (const d of OVERDUE_MILESTONES_DAYS) events.push({ at: due + d * DAY, label: `relance J+${d} du tour ${c.cycleNumber}` });
        if (t.penaltyAmount > 0) events.push({ at: due + t.penaltyGraceDays * DAY + MINUTE, label: `pénalités de retard du tour ${c.cycleNumber}` });
      }
      if (c.status === "PAYOUT_DECLARED" && c.payoutDeclaredAt) {
        events.push({ at: c.payoutDeclaredAt.getTime() + DAY + MINUTE, label: `relance de confirmation de réception du tour ${c.cycleNumber}` });
      }
    }
  }
  const future = events.filter((e) => e.at > now);
  if (future.length === 0) return null;
  const at = Math.min(...future.map((e) => e.at));
  const labels = [...new Set(future.filter((e) => e.at === at).map((e) => e.label))];
  return { at: new Date(at), label: labels.join(" ; ") };
}

export type AdvanceTarget = { days: number } | { to: Date } | { nextEvent: true };

// Avance l'horloge (jamais en arrière), puis laisse l'application faire ce que ferait le cron à cette date :
// pénalités échues et relances, limitées à CETTE simulation.
export async function advanceClock(db: Db, i: { ownerId: string; simulationId: string; target: AdvanceTarget }) {
  const sim = await assertOwner(db, i.ownerId, i.simulationId);
  let to: Date;
  if ("days" in i.target) {
    if (!Number.isInteger(i.target.days) || i.target.days < 1 || i.target.days > 400) throw new DomainError("INVALID_DATE", "Avancez de 1 à 400 jours à la fois.");
    to = new Date(sim.simulatedNow.getTime() + i.target.days * DAY);
  } else if ("to" in i.target) {
    to = i.target.to;
    if (Number.isNaN(to.getTime())) throw new DomainError("INVALID_DATE", "Date invalide.");
  } else {
    const ev = await nextEvent(db, sim.id);
    if (!ev) throw new DomainError("NO_EVENT", "Aucun événement à venir : toutes les cotisations sont payées. Avancez de quelques jours ou jouez le tour suivant.");
    to = ev.at;
  }
  if (to.getTime() > sim.createdAt.getTime() + MAX_AHEAD_MS) throw new DomainError("CLOCK_TOO_FAR", "La date simulée ne peut pas dépasser 5 ans après la création de la simulation.");

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM simulation WHERE id = ${sim.id} FOR UPDATE`;
    const cur = await tx.simulation.findUniqueOrThrow({ where: { id: sim.id } });
    if (to.getTime() <= cur.simulatedNow.getTime()) {
      throw new DomainError("CLOCK_BACKWARDS", "La date doit être postérieure à la date simulée actuelle. Pour revenir en arrière, créez une nouvelle simulation.");
    }
    await tx.simulation.update({ where: { id: sim.id }, data: { simulatedNow: to } });
  }, LEDGER_TX);

  const scope = { simulationId: sim.id };
  const penalties = await applyDuePenalties(db, to, scope);
  const reminders = await planReminders(db, to, scope);
  return { now: to, penalties, reminders };
}

// -----------------------------------------------------------------------------
// Scénarios : les personnages agissent, avec les vraies fonctions métier.
// -----------------------------------------------------------------------------
type ScenarioInput = { ownerId: string; simulationId: string; tontineId: string };

async function loadScenario(db: Db, i: ScenarioInput) {
  const sim = await assertOwner(db, i.ownerId, i.simulationId);
  const t = await db.tontine.findUnique({ where: { id: i.tontineId } });
  if (!t || t.simulationId !== sim.id) throw new DomainError("NOT_FOUND", "Tontine introuvable dans cette simulation.");
  if (t.status !== "ACTIVE") throw new DomainError("TONTINE_NOT_ACTIVE", "La tontine n'est pas active (en préparation ou terminée).");
  const [president, treasurer] = await Promise.all([
    db.tontineMember.findFirstOrThrow({ where: { tontineId: t.id, role: "PRESIDENT" } }),
    db.tontineMember.findFirstOrThrow({ where: { tontineId: t.id, role: "TREASURER" } }),
  ]);
  return { sim, tontine: t, president, treasurer };
}

// Les membres du tour en cours paient (sauf `unpaid` simples membres, pour montrer un retard) ; le trésorier valide.
// Le trésorier est validé par le président : personne ne valide sa propre cotisation.
export async function payCurrentCycle(db: Db, i: ScenarioInput & { unpaid?: number }) {
  const { sim, president, treasurer } = await loadScenario(db, i);
  const now = sim.simulatedNow;
  const cycle = await db.cycle.findFirst({ where: { tontineId: i.tontineId, status: "COLLECTING" }, include: { contributions: { include: { member: true } } } });
  if (!cycle) throw new DomainError("NO_CURRENT_CYCLE", "Aucun tour n'est en cours de collecte.");

  const todo = cycle.contributions.filter((c) => c.status !== "PAID").sort((a, b) => +a.member.joinedAt - +b.member.joinedAt);
  const skippable = todo.filter((c) => c.member.role === "MEMBER");
  const nSkip = Math.min(Math.max(0, Math.trunc(i.unpaid ?? 0)), skippable.length);
  const skip = new Set((nSkip > 0 ? skippable.slice(-nSkip) : []).map((c) => c.id));

  let paid = 0;
  for (const c of todo) {
    if (skip.has(c.id)) continue;
    const remaining = c.amountDue + c.penaltyAmount - c.amountPaid;
    if (remaining <= 0) continue;
    const d = await declarePayment(db, {
      contributionId: c.id, actorUserId: c.member.userId, amount: remaining, method: "AIRTEL_MONEY",
      operatorReference: simReference(), paidAt: now, note: "Paiement simulé", now,
    });
    const validator = c.member.role === "TREASURER" ? president : treasurer;
    await reviewDeclaration(db, { declarationId: d.id, actorUserId: validator.userId, decision: "VALIDATE", now });
    paid++;
  }
  await planReminders(db, now, { simulationId: sim.id }); // annule les relances devenues sans objet
  return { cycleNumber: cycle.cycleNumber, paid, unpaid: skip.size };
}

// Le trésorier remet la cagnotte, le bénéficiaire confirme : le tour suivant s'ouvre.
export async function payoutCurrentCycle(db: Db, i: ScenarioInput) {
  const { sim, treasurer } = await loadScenario(db, i);
  const now = sim.simulatedNow;
  const cycle = await db.cycle.findFirst({ where: { tontineId: i.tontineId, status: "COLLECTING" }, include: { beneficiary: true } });
  if (!cycle) throw new DomainError("NO_CURRENT_CYCLE", "Aucun tour n'est en cours de collecte.");
  if (cycle.totalCollected <= 0) throw new DomainError("NOTHING_COLLECTED", "Rien n'a encore été collecté : faites d'abord payer les membres.");
  const declared = await declarePayout(db, { cycleId: cycle.id, actorUserId: treasurer.userId, amount: cycle.totalCollected, method: "CASH", now });
  const confirmed = await confirmPayout(db, { cycleId: cycle.id, actorUserId: cycle.beneficiary.userId, now });
  return { cycleNumber: cycle.cycleNumber, shortfall: declared.shortfall, completed: confirmed.completed };
}

export async function playCycle(db: Db, i: ScenarioInput) {
  const paid = await payCurrentCycle(db, { ...i, unpaid: 0 });
  const payout = await payoutCurrentCycle(db, i);
  return { cycleNumber: paid.cycleNumber, paid: paid.paid, completed: payout.completed };
}

// « Film » de la tontine : pour chaque tour restant, l'horloge avance jusqu'à la veille de l'échéance, tout le monde paie,
// la cagnotte est remise et confirmée. Dérouler 12 mois prend quelques secondes.
export async function playRemainingCycles(db: Db, i: ScenarioInput) {
  let played = 0;
  for (let guard = 0; guard < MAX_MEMBERS * 2; guard++) {
    const cycle = await db.cycle.findFirst({ where: { tontineId: i.tontineId, status: "COLLECTING" } });
    if (!cycle) break;
    const sim = await db.simulation.findUniqueOrThrow({ where: { id: i.simulationId } });
    const target = new Date(cycle.dueDate.getTime() - 2 * HOUR);
    if (target.getTime() > sim.simulatedNow.getTime()) await advanceClock(db, { ownerId: i.ownerId, simulationId: i.simulationId, target: { to: target } });
    await playCycle(db, i);
    played++;
  }
  return { played };
}

// -----------------------------------------------------------------------------
// Suppression
// -----------------------------------------------------------------------------
// Supprime TOUT ce qui appartient à la simulation, et rien d'autre. C'est la seule suppression physique de données
// financières de l'application : elle ne s'applique qu'à des données fictives, et refuse de s'exécuter si une vraie
// personne s'est retrouvée membre d'une tontine de la simulation.
export async function purgeSimulation(db: Db, simulationId: string) {
  await db.$transaction(async (tx) => {
    const tontineIds = (await tx.tontine.findMany({ where: { simulationId }, select: { id: true } })).map((t) => t.id);
    const realMembers = await tx.tontineMember.count({ where: { tontineId: { in: tontineIds }, user: { simulationId: null } } });
    if (realMembers > 0) throw new DomainError("PURGE_REFUSED", "Suppression refusée : un compte réel est membre d'une tontine de cette simulation.");
    const inTontines = { in: tontineIds };
    await tx.reminder.deleteMany({ where: { cycle: { tontineId: inTontines } } });
    await tx.paymentDeclaration.deleteMany({ where: { contribution: { cycle: { tontineId: inTontines } } } });
    await tx.contribution.deleteMany({ where: { cycle: { tontineId: inTontines } } });
    await tx.cycle.deleteMany({ where: { tontineId: inTontines } });
    await tx.auditLog.deleteMany({ where: { tontineId: inTontines } });
    await tx.subscriptionInvoice.deleteMany({ where: { tontineId: inTontines } });
    await tx.tontineMember.deleteMany({ where: { tontineId: inTontines } });
    await tx.tontine.deleteMany({ where: { simulationId } });
    await tx.user.deleteMany({ where: { simulationId } }); // sessions et comptes liés partent en cascade
    await tx.simulation.deleteMany({ where: { id: simulationId } });
  }, { timeout: 60_000 });
}

export async function deleteSimulation(db: Db, i: { ownerId: string; simulationId: string }) {
  const sim = await assertOwner(db, i.ownerId, i.simulationId);
  await purgeSimulation(db, sim.id);
}
