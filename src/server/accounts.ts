import type { Db } from "./db-types";
import { DomainError, isUniqueViolation } from "./errors";
import { tempEmailFor, isFictivePhone } from "../lib/phone";
import { normalizePhone, needsName } from "./tontine/setup";
import { LEDGER_TX } from "./tontine/ledger";
import {
  ACCESS_CODE_TTL_MS, ATTEMPTS_PER_SERIES, PIN_RE, assertValidNewPin, derivePassword, formatAccessCode,
  generateAccessCode, hashAccessCode, lockMsForFailures, matchesAdminSetupCode,
} from "./pin";

// Ports vers Better Auth (branchés dans src/server/auth-port.ts ; remplacés par des doublures dans les tests).
export type CredentialPort = { setPassword(userId: string, derivedPassword: string): Promise<void> };
export type SignIn = (email: string, derivedPassword: string) => Promise<boolean>;

const cleanName = (n: string) => n.trim().replace(/\s+/g, " ");

// ---------------------------------------------------------------------------
// Tentatives : chaque essai est compté AVANT d'être vérifié, sous verrou de ligne.
// Des requêtes simultanées ne peuvent donc pas dépasser la série en cours : la 5e déclenche le blocage,
// la 6e, même parallèle, est refusée.
// ---------------------------------------------------------------------------
async function admitAttempt(db: Db, userId: string, now: Date) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`user\` WHERE id = ${userId} FOR UPDATE`;
    const u = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (u.pinLockedUntil && u.pinLockedUntil > now) throw lockedError(u.pinLockedUntil, now);
    const failed = u.pinFailedCount + 1;
    const ms = lockMsForFailures(failed);
    await tx.user.update({ where: { id: userId }, data: { pinFailedCount: failed, pinLockedUntil: ms > 0 ? new Date(now.getTime() + ms) : null } });
    return { failed, lockMs: ms };
  }, LEDGER_TX);
}

const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));
const lockedError = (until: Date, now: Date) => {
  const m = minutes(until.getTime() - now.getTime());
  const label = m >= 120 ? `${Math.ceil(m / 60)} heures` : m >= 60 ? "1 heure" : `${m} minute${m > 1 ? "s" : ""}`;
  return new DomainError("LOCKED", `Trop d'essais. Ce compte est bloqué, réessayez dans ${label}.`);
};
const failureError = (a: { failed: number; lockMs: number }, base: string) => {
  if (a.lockMs > 0) return new DomainError("LOCKED", `${base} Trop d'essais : le compte est bloqué pour ${minutes(a.lockMs)} minutes.`);
  const left = ATTEMPTS_PER_SERIES - (a.failed % ATTEMPTS_PER_SERIES);
  return new DomainError("BAD_CREDENTIALS", `${base} Il reste ${left} essai${left > 1 ? "s" : ""} avant blocage.`);
};

const resetAttempts = (db: Db, userId: string) =>
  db.user.updateMany({ where: { id: userId, OR: [{ pinFailedCount: { gt: 0 } }, { pinLockedUntil: { not: null } }] }, data: { pinFailedCount: 0, pinLockedUntil: null } });

// ---------------------------------------------------------------------------
// Connexion : numéro + PIN.
// ---------------------------------------------------------------------------
export async function loginWithPin(db: Db, signIn: SignIn, i: { phone: string; pin: string; now?: Date }) {
  const now = i.now ?? new Date();
  const phone = normalizePhone(i.phone);
  const generic = new DomainError("BAD_CREDENTIALS", "Numéro ou PIN incorrect.");
  const user = await db.user.findUnique({ where: { phoneNumber: phone } });
  if (!user || user.simulationId) throw generic; // un personnage fictif ne se connecte jamais
  if (!user.pinSetAt) throw new DomainError("NOT_ACTIVATED", "Ce compte n'est pas encore activé. Utilisez « J'ai un code d'accès » avec le code remis par le responsable de votre tontine.");
  if (!PIN_RE.test(i.pin)) throw generic;
  const attempt = await admitAttempt(db, user.id, now);
  const ok = await signIn(tempEmailFor(phone), derivePassword(phone, i.pin));
  if (!ok) throw failureError(attempt, "Numéro ou PIN incorrect.");
  await resetAttempts(db, user.id);
  return { userId: user.id };
}

// ---------------------------------------------------------------------------
// Création d'un compte par une personne inconnue de la plateforme (typiquement un organisateur).
// Un numéro déjà connu n'est pas réutilisable ici, sauf une coquille vide : compte sans PIN,
// sans aucune tontine, non administrateur.
// ---------------------------------------------------------------------------
export async function registerAccount(db: Db, port: CredentialPort, i: { name: string; phone: string; pin: string; now?: Date }) {
  const now = i.now ?? new Date();
  const name = cleanName(i.name);
  if (name.length < 2 || name.length > 100 || needsName(name)) throw new DomainError("INVALID_NAME", "Indiquez votre nom complet.");
  assertValidNewPin(i.pin);
  const phone = normalizePhone(i.phone);
  if (isFictivePhone(phone)) throw new DomainError("INVALID_PHONE", "Numéro invalide. Exemple attendu : +241 77 12 34 56.");
  const known = new DomainError("PHONE_KNOWN", "Ce numéro est déjà enregistré. Connectez-vous avec votre PIN, ou utilisez « J'ai un code d'accès » si le responsable de votre tontine vous en a remis un.");

  let userId: string;
  let created = false;
  try {
    userId = await db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM \`user\` WHERE phoneNumber = ${phone} FOR UPDATE`;
      if (rows.length === 0) {
        created = true;
        return (await tx.user.create({ data: { name, phoneNumber: phone, email: tempEmailFor(phone), pinSetAt: now } })).id;
      }
      const u = await tx.user.findUniqueOrThrow({ where: { id: rows[0].id }, include: { _count: { select: { memberships: true, tontinesCreated: true } } } });
      const shell = !u.pinSetAt && u.platformRole === "USER" && u._count.memberships === 0 && u._count.tontinesCreated === 0;
      if (!shell) throw known;
      await tx.user.update({ where: { id: u.id }, data: { name, pinSetAt: now, pinFailedCount: 0, pinLockedUntil: null } });
      return u.id;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw known;
    throw e;
  }
  try {
    await port.setPassword(userId, derivePassword(phone, i.pin));
  } catch (e) {
    // Retour à l'état précédent : le numéro reste utilisable.
    if (created) await db.user.delete({ where: { id: userId } }).catch(() => {});
    else await db.user.update({ where: { id: userId }, data: { pinSetAt: null } }).catch(() => {});
    throw e;
  }
  return { userId, phone };
}

// ---------------------------------------------------------------------------
// Qui peut émettre un code d'accès (inscription d'un membre ajouté, ou PIN oublié) ?
//  - l'administrateur de la plateforme : tout le monde ;
//  - un président : les membres de ses tontines ; un trésorier : les simples membres de ses tontines ;
//  - dans tous les cas, seulement si CHAQUE tontine de la personne est gérée par l'émetteur.
//    Sinon un responsable pourrait prendre le compte d'un membre qui appartient aussi à un autre groupe
//    (et y confirmer une réception de cagnotte à sa place) ;
//  - jamais pour un administrateur de la plateforme, ni pour soi-même.
// ---------------------------------------------------------------------------
async function assertMayIssue(db: Db, actorId: string, target: { id: string; platformRole: string }) {
  const [theirs, mine] = await Promise.all([
    db.tontineMember.findMany({ where: { userId: target.id }, select: { tontineId: true, role: true } }),
    db.tontineMember.findMany({ where: { userId: actorId }, select: { tontineId: true, role: true } }),
  ]);
  if (target.platformRole === "ADMIN") throw new DomainError("FORBIDDEN", "Ce compte est réservé à l'administrateur de la plateforme.");
  if (theirs.length === 0) throw new DomainError("FORBIDDEN", "Cette personne n'appartient à aucune de vos tontines.");
  const myRole = new Map(mine.map((m) => [m.tontineId, m.role]));
  for (const m of theirs) {
    const r = myRole.get(m.tontineId);
    if (r === undefined || (r !== "PRESIDENT" && r !== "TREASURER")) {
      throw new DomainError("FORBIDDEN", "Cette personne appartient aussi à une tontine que vous ne gérez pas. Seul l'administrateur de la plateforme peut lui remettre un code d'accès.");
    }
    if (r === "TREASURER" && m.role !== "MEMBER") {
      throw new DomainError("FORBIDDEN", "Seul le président peut remettre un code d'accès au trésorier ou au président.");
    }
  }
}

export async function issueAccessCode(db: Db, i: { actorUserId: string; targetUserId: string; now?: Date }) {
  const now = i.now ?? new Date();
  const actor = await db.user.findUniqueOrThrow({ where: { id: i.actorUserId } });
  const target = await db.user.findUnique({ where: { id: i.targetUserId } });
  if (!target) throw new DomainError("NOT_FOUND", "Personne introuvable.");
  if (actor.id === target.id) throw new DomainError("SELF_CODE", "Vous ne pouvez pas vous remettre un code à vous-même.");
  if (actor.simulationId || target.simulationId) {
    throw new DomainError("SIMULATION_NO_CODE", "Mode démonstration : les personnages fictifs n'ont pas de code d'accès, l'opérateur les incarne directement.");
  }
  if (actor.platformRole !== "ADMIN") await assertMayIssue(db, actor.id, target);
  const code = generateAccessCode();
  const expiresAt = new Date(now.getTime() + ACCESS_CODE_TTL_MS);
  await db.$transaction([
    db.accessCode.updateMany({ where: { userId: target.id, usedAt: null }, data: { usedAt: now } }), // un seul code actif à la fois
    db.accessCode.create({ data: { userId: target.id, codeHash: hashAccessCode(target.id, code), expiresAt, issuedById: actor.id } }),
  ]);
  return { code: formatAccessCode(code), expiresAt, name: target.name, phone: target.phoneNumber };
}

// ---------------------------------------------------------------------------
// Activation (première connexion d'un membre ajouté) ou réinitialisation du PIN, avec un code d'accès.
// Le code est consommé AVANT l'écriture du PIN : deux utilisations simultanées ne peuvent pas
// s'écraser l'une l'autre. Les sessions ouvertes sur ce compte sont fermées.
// ---------------------------------------------------------------------------
export async function claimWithAccessCode(db: Db, port: CredentialPort, i: { phone: string; code: string; pin: string; now?: Date }) {
  const now = i.now ?? new Date();
  assertValidNewPin(i.pin);
  const phone = normalizePhone(i.phone);
  const bad = "Code d'accès incorrect ou expiré.";
  const user = await db.user.findUnique({ where: { phoneNumber: phone } });
  if (!user || user.simulationId) throw new DomainError("BAD_CODE", `${bad} Demandez-en un nouveau au responsable de votre tontine.`);
  const attempt = await admitAttempt(db, user.id, now);
  const consumed = await db.accessCode.updateMany({
    where: { userId: user.id, codeHash: hashAccessCode(user.id, i.code), usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  const viaSetupCode = consumed.count !== 1 && user.platformRole === "ADMIN" && matchesAdminSetupCode(i.code);
  if (consumed.count !== 1 && !viaSetupCode) throw failureError(attempt, bad);
  await port.setPassword(user.id, derivePassword(phone, i.pin));
  await db.$transaction([
    db.user.update({ where: { id: user.id }, data: { pinSetAt: now, pinFailedCount: 0, pinLockedUntil: null } }),
    db.session.deleteMany({ where: { userId: user.id } }),
  ]);
  return { userId: user.id, phone };
}
