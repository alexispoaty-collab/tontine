import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { db, resetDb, makeTontine, makeUser, expectDomainError } from "./helpers";
import { registerAccount, loginWithPin, issueAccessCode, claimWithAccessCode, type CredentialPort, type SignIn } from "../src/server/accounts";
import { derivePassword } from "../src/server/pin";
import { tempEmailFor } from "../src/lib/phone";

process.env.PIN_PEPPER = "test-pepper-0123456789-0123456789-abcdef-xyz";

before(resetDb);
after(() => db.$disconnect());

// Doublures de Better Auth : une table email -> empreinte, et un compteur d'appels de vérification.
const creds = new Map<string, string>();
let signInCalls = 0;
const port: CredentialPort = {
  async setPassword(userId, pwd) {
    const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
    creds.set(u.email, pwd);
  },
};
const signIn: SignIn = async (email, pwd) => { signInCalls++; return creds.get(email) === pwd; };

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date("2030-06-01T10:00:00Z");
let seq = 0;
const freshPhone = () => `+2416611${String(++seq).padStart(4, "0")}`;
const activate = async (userId: string, pin: string) => {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
  creds.set(u.email, derivePassword(u.phoneNumber, pin));
  await db.user.update({ where: { id: userId }, data: { pinSetAt: NOW } });
  return u;
};

test("création de compte : PIN faible refusé, connexion, mauvais PIN, numéro déjà pris", async () => {
  const phone = freshPhone();
  await expectDomainError(registerAccount(db, port, { name: "Awa Test", phone, pin: "1234", now: NOW }), "WEAK_PIN");
  await expectDomainError(registerAccount(db, port, { name: "+24166", phone, pin: "2468", now: NOW }), "INVALID_NAME");
  const r = await registerAccount(db, port, { name: "Awa Test", phone, pin: "2468", now: NOW });
  const u = await db.user.findUniqueOrThrow({ where: { id: r.userId } });
  assert.equal(u.pinSetAt?.toISOString(), NOW.toISOString());
  assert.equal(creds.get(u.email), derivePassword(phone, "2468"));
  assert.notEqual(creds.get(u.email), "2468"); // jamais le PIN brut
  await loginWithPin(db, signIn, { phone, pin: "2468", now: NOW });
  await expectDomainError(loginWithPin(db, signIn, { phone, pin: "1357", now: NOW }), "BAD_CREDENTIALS");
  await expectDomainError(registerAccount(db, port, { name: "Pirate", phone, pin: "8642", now: NOW }), "PHONE_KNOWN");
  assert.equal(creds.get(u.email), derivePassword(phone, "2468")); // le PIN du propriétaire n'a pas bougé
});

test("création de compte : seule une coquille vide est réutilisable", async () => {
  const shellPhone = freshPhone();
  const shell = await db.user.create({ data: { name: shellPhone, phoneNumber: shellPhone, email: tempEmailFor(shellPhone) } });
  await registerAccount(db, port, { name: "Brice Test", phone: shellPhone, pin: "2468", now: NOW });
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: shell.id } })).name, "Brice Test");

  // membre ajouté par un responsable, jamais activé : le numéro est protégé
  const { users } = await makeTontine({ n: 3 });
  await expectDomainError(registerAccount(db, port, { name: "Usurpateur", phone: users[2].phoneNumber, pin: "2468", now: NOW }), "PHONE_KNOWN");
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: users[2].id } })).pinSetAt, null);

  // administrateur sans PIN : jamais réclamable par inscription libre
  const adminPhone = freshPhone();
  await db.user.create({ data: { name: "Admin Test", phoneNumber: adminPhone, email: tempEmailFor(adminPhone), platformRole: "ADMIN" } });
  await expectDomainError(registerAccount(db, port, { name: "Usurpateur", phone: adminPhone, pin: "2468", now: NOW }), "PHONE_KNOWN");
});

test("émission d'un code : droits du président, du trésorier, des membres et des autres groupes", async () => {
  const { t, users } = await makeTontine({ n: 4 }); // [0] président, [1] trésorier, [2] et [3] membres
  const [pres, tres, m1, m2] = users;
  await issueAccessCode(db, { actorUserId: pres.id, targetUserId: m1.id, now: NOW });
  await issueAccessCode(db, { actorUserId: pres.id, targetUserId: tres.id, now: NOW });
  await issueAccessCode(db, { actorUserId: tres.id, targetUserId: m1.id, now: NOW });
  await expectDomainError(issueAccessCode(db, { actorUserId: tres.id, targetUserId: pres.id, now: NOW }), "FORBIDDEN");
  await expectDomainError(issueAccessCode(db, { actorUserId: m1.id, targetUserId: m2.id, now: NOW }), "FORBIDDEN");
  await expectDomainError(issueAccessCode(db, { actorUserId: pres.id, targetUserId: pres.id, now: NOW }), "SELF_CODE");
  const outsider = await makeUser("Étranger Test");
  await expectDomainError(issueAccessCode(db, { actorUserId: pres.id, targetUserId: outsider.id, now: NOW }), "FORBIDDEN");
  await expectDomainError(issueAccessCode(db, { actorUserId: outsider.id, targetUserId: m1.id, now: NOW }), "FORBIDDEN");

  // m2 appartient aussi à un autre groupe : le président du premier ne peut pas le réinitialiser
  const other = await makeTontine({ n: 2 });
  await db.tontineMember.create({ data: { tontineId: other.t.id, userId: m2.id, role: "MEMBER" } });
  await expectDomainError(issueAccessCode(db, { actorUserId: pres.id, targetUserId: m2.id, now: NOW }), "FORBIDDEN");
  await expectDomainError(issueAccessCode(db, { actorUserId: other.president.id, targetUserId: m2.id, now: NOW }), "FORBIDDEN"); // et réciproquement
  const adminPhone = freshPhone();
  const admin = await db.user.create({ data: { name: "Admin", phoneNumber: adminPhone, email: tempEmailFor(adminPhone), platformRole: "ADMIN" } });
  await issueAccessCode(db, { actorUserId: admin.id, targetUserId: m2.id, now: NOW }); // l'administrateur peut

  // un compte administrateur ne se réinitialise pas depuis une tontine
  await db.tontineMember.create({ data: { tontineId: t.id, userId: admin.id, role: "MEMBER" } });
  await expectDomainError(issueAccessCode(db, { actorUserId: pres.id, targetUserId: admin.id, now: NOW }), "FORBIDDEN");
});

test("code d'accès : usage unique, expiration, remplacement, PIN faible sans perte du code, sessions fermées", async () => {
  const { users } = await makeTontine({ n: 3 });
  const [pres, , m] = users;
  const wrong = "ZZZZ-ZZZZ";

  const c1 = await issueAccessCode(db, { actorUserId: pres.id, targetUserId: m.id, now: NOW });
  assert.match(c1.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(c1.expiresAt.getTime(), NOW.getTime() + 72 * HOUR);
  await expectDomainError(claimWithAccessCode(db, port, { phone: m.phoneNumber, code: wrong, pin: "2468", now: NOW }), "BAD_CREDENTIALS");
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: m.id } })).pinFailedCount, 1);

  // un code remplacé ne marche plus
  const c2 = await issueAccessCode(db, { actorUserId: pres.id, targetUserId: m.id, now: NOW });
  await expectDomainError(claimWithAccessCode(db, port, { phone: m.phoneNumber, code: c1.code, pin: "2468", now: NOW }), "BAD_CREDENTIALS");

  // PIN trop faible : refusé avant de consommer le code
  await expectDomainError(claimWithAccessCode(db, port, { phone: m.phoneNumber, code: c2.code, pin: "0000", now: NOW }), "WEAK_PIN");
  await db.session.create({ data: { token: `tok-${m.id}`, expiresAt: new Date(NOW.getTime() + 30 * 24 * HOUR), userId: m.id } });
  await claimWithAccessCode(db, port, { phone: m.phoneNumber.replace("+241", "0"), code: c2.code.toLowerCase(), pin: "2468", now: NOW });
  const after = await db.user.findUniqueOrThrow({ where: { id: m.id } });
  assert.notEqual(after.pinSetAt, null);
  assert.equal(after.pinFailedCount, 0);
  assert.equal(await db.session.count({ where: { userId: m.id } }), 0);
  await loginWithPin(db, signIn, { phone: m.phoneNumber, pin: "2468", now: NOW });

  // usage unique
  await expectDomainError(claimWithAccessCode(db, port, { phone: m.phoneNumber, code: c2.code, pin: "8642", now: NOW }), "BAD_CREDENTIALS");
  await expectDomainError(loginWithPin(db, signIn, { phone: m.phoneNumber, pin: "8642", now: NOW }), "BAD_CREDENTIALS");

  // PIN oublié : nouveau code, nouveau PIN, l'ancien cesse de marcher
  const c3 = await issueAccessCode(db, { actorUserId: pres.id, targetUserId: m.id, now: NOW });
  await claimWithAccessCode(db, port, { phone: m.phoneNumber, code: c3.code, pin: "8642", now: NOW });
  await loginWithPin(db, signIn, { phone: m.phoneNumber, pin: "8642", now: NOW });
  await expectDomainError(loginWithPin(db, signIn, { phone: m.phoneNumber, pin: "2468", now: NOW }), "BAD_CREDENTIALS");

  // expiration
  const c4 = await issueAccessCode(db, { actorUserId: pres.id, targetUserId: m.id, now: NOW });
  await expectDomainError(claimWithAccessCode(db, port, { phone: m.phoneNumber, code: c4.code, pin: "2468", now: new Date(NOW.getTime() + 73 * HOUR) }), "BAD_CREDENTIALS");
});

test("connexion : compte inconnu, compte non activé", async () => {
  await expectDomainError(loginWithPin(db, signIn, { phone: "+24166999999", pin: "2468", now: NOW }), "BAD_CREDENTIALS");
  const { users } = await makeTontine({ n: 2 });
  await expectDomainError(loginWithPin(db, signIn, { phone: users[1].phoneNumber, pin: "2468", now: NOW }), "NOT_ACTIVATED");
});

test("verrouillage : 5 essais, blocage même avec le bon PIN, durée croissante, remise à zéro après succès", async () => {
  const u = await activate((await makeUser("Verrou Test")).id, "2468");
  const phone = u.phoneNumber;
  for (let i = 1; i <= 4; i++) await expectDomainError(loginWithPin(db, signIn, { phone, pin: "1357", now: NOW }), "BAD_CREDENTIALS");
  await expectDomainError(loginWithPin(db, signIn, { phone, pin: "1357", now: NOW }), "LOCKED"); // la 5e déclenche le blocage
  await expectDomainError(loginWithPin(db, signIn, { phone, pin: "2468", now: NOW }), "LOCKED"); // bon PIN, mais bloqué
  await expectDomainError(loginWithPin(db, signIn, { phone, pin: "2468", now: new Date(NOW.getTime() + 14 * MIN) }), "LOCKED");

  // après 15 min : 2e série ; une 10e erreur bloque 30 min
  const later = new Date(NOW.getTime() + 16 * MIN);
  for (let i = 6; i <= 9; i++) await expectDomainError(loginWithPin(db, signIn, { phone, pin: "1357", now: later }), "BAD_CREDENTIALS");
  await expectDomainError(loginWithPin(db, signIn, { phone, pin: "1357", now: later }), "LOCKED");
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: u.id } })).pinLockedUntil?.getTime(), later.getTime() + 30 * MIN);

  // un succès efface tout
  const muchLater = new Date(later.getTime() + 31 * MIN);
  await loginWithPin(db, signIn, { phone, pin: "2468", now: muchLater });
  const clean = await db.user.findUniqueOrThrow({ where: { id: u.id } });
  assert.equal(clean.pinFailedCount, 0);
  assert.equal(clean.pinLockedUntil, null);
});

test("verrouillage : 12 tentatives simultanées ne donnent pas plus de 5 vérifications", async () => {
  const u = await activate((await makeUser("Rafale Test")).id, "2468");
  signInCalls = 0;
  const results = await Promise.allSettled(
    Array.from({ length: 12 }, () => loginWithPin(db, signIn, { phone: u.phoneNumber, pin: "1357", now: NOW })),
  );
  assert.equal(results.every((r) => r.status === "rejected"), true);
  assert.ok(signInCalls <= 5, `vérifications : ${signInCalls}`);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: u.id } })).pinFailedCount, 5);
});

test("code de mise en route : seulement pour un administrateur, et refus pour les autres", async () => {
  process.env.ADMIN_SETUP_CODE = "Mise-en-route-2026-ABC";
  try {
    const adminPhone = freshPhone();
    const admin = await db.user.create({ data: { name: "Admin Test", phoneNumber: adminPhone, email: tempEmailFor(adminPhone), platformRole: "ADMIN" } });
    const user = await makeUser("Simple Test");
    await expectDomainError(claimWithAccessCode(db, port, { phone: user.phoneNumber, code: "Mise-en-route-2026-ABC", pin: "2468", now: NOW }), "BAD_CREDENTIALS");
    await claimWithAccessCode(db, port, { phone: adminPhone, code: "mise en route 2026 abc", pin: "2468", now: NOW });
    await loginWithPin(db, signIn, { phone: adminPhone, pin: "2468", now: NOW });
    assert.notEqual((await db.user.findUniqueOrThrow({ where: { id: admin.id } })).pinSetAt, null);
    delete process.env.ADMIN_SETUP_CODE;
    await expectDomainError(claimWithAccessCode(db, port, { phone: adminPhone, code: "Mise-en-route-2026-ABC", pin: "8642", now: NOW }), "BAD_CREDENTIALS");
  } finally {
    delete process.env.ADMIN_SETUP_CODE;
  }
});
