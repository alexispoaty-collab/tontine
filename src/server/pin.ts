import { createHmac, createHash, randomInt, timingSafeEqual } from "node:crypto";
import { DomainError } from "./errors";

// ---------------------------------------------------------------------------
// PIN à 4 chiffres : 10 000 combinaisons seulement. La sécurité repose donc sur :
//  1. le verrouillage du compte (voir lockMsForFailures) : 5 essais, puis blocage croissant ;
//  2. un secret serveur (PIN_PEPPER) : la base de données seule ne permet pas de retrouver un PIN ;
//  3. le refus des PIN triviaux ;
//  4. l'impossibilité d'activer un compte sans code d'accès émis par un responsable de tontine.
// ---------------------------------------------------------------------------

export const PIN_RE = /^\d{4}$/;
export const ATTEMPTS_PER_SERIES = 5;
export const ACCESS_CODE_TTL_MS = 72 * 3_600_000;

const TRIVIAL = new Set([
  "0000", "1111", "2222", "3333", "4444", "5555", "6666", "7777", "8888", "9999",
  "0123", "1234", "2345", "3456", "4567", "5678", "6789", "3210", "4321", "5432", "6543", "7654", "8765", "9876",
  "1212", "2121", "1122", "2580", "0852", "1010", "2000", "1004",
]);

// À la création ou au changement d'un PIN.
export function assertValidNewPin(pin: string) {
  if (!PIN_RE.test(pin)) throw new DomainError("INVALID_PIN", "Le PIN doit comporter exactement 4 chiffres.");
  if (TRIVIAL.has(pin)) throw new DomainError("WEAK_PIN", "Ce PIN est trop facile à deviner (par exemple 0000 ou 1234). Choisissez-en un autre.");
}

function pepper() {
  const p = process.env.PIN_PEPPER ?? "";
  if (p.length < 32) throw new Error("PIN_PEPPER manquante ou trop courte (32 caractères minimum).");
  return p;
}

// Ce que Better Auth reçoit comme « mot de passe » : jamais le PIN lui-même, mais une empreinte
// liée au numéro et au secret serveur. Modifier PIN_PEPPER invalide tous les PIN.
export const derivePassword = (phoneE164: string, pin: string) =>
  createHmac("sha256", pepper()).update(`pin-v1:${phoneE164}:${pin}`).digest("hex");

// ---------------------------------------------------------------------------
// Code d'accès : 8 caractères, sans I, L, O, 0, 1 (lisibles à voix haute et par WhatsApp).
// ---------------------------------------------------------------------------
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generateAccessCode(): string {
  let c = "";
  for (let i = 0; i < 8; i++) c += ALPHABET[randomInt(ALPHABET.length)];
  return c;
}
export const formatAccessCode = (c: string) => `${c.slice(0, 4)}-${c.slice(4)}`;
export const normalizeAccessCode = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9]/g, "");

export const hashAccessCode = (userId: string, code: string) =>
  createHmac("sha256", pepper()).update(`code-v1:${userId}:${normalizeAccessCode(code)}`).digest("hex");

// Code de mise en route de l'administrateur de la plateforme (variable ADMIN_SETUP_CODE), à retirer après usage.
export function matchesAdminSetupCode(code: string): boolean {
  const expected = process.env.ADMIN_SETUP_CODE ?? "";
  if (expected.length < 16) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(normalizeAccessCode(code)), h(normalizeAccessCode(expected)));
}

// ---------------------------------------------------------------------------
// Verrouillage : toutes les 5 tentatives échouées, le compte est bloqué 15 min, puis 30 min,
// 1 h, 2 h… plafonné à 24 h. Un succès remet le compteur à zéro.
// ---------------------------------------------------------------------------
export function lockMsForFailures(failed: number): number {
  if (failed <= 0 || failed % ATTEMPTS_PER_SERIES !== 0) return 0;
  const series = failed / ATTEMPTS_PER_SERIES;
  return Math.min(24 * 3_600_000, 15 * 60_000 * 2 ** (series - 1));
}
