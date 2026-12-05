import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertValidNewPin, derivePassword, generateAccessCode, formatAccessCode, normalizeAccessCode,
  hashAccessCode, lockMsForFailures, matchesAdminSetupCode,
} from "../src/server/pin";

process.env.PIN_PEPPER = "test-pepper-0123456789-0123456789-abcdef-xyz";
const MIN = 60_000;
const throwsCode = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: unknown) => (e as { code?: string }).code === code, code);

test("PIN : 4 chiffres exactement, PIN triviaux refusés", () => {
  for (const ok of ["2468", "7391", "0420", "1357"]) assert.doesNotThrow(() => assertValidNewPin(ok), ok);
  for (const bad of ["123", "12345", "abcd", "12 4", "", "٢٤٦٨"]) throwsCode(() => assertValidNewPin(bad), "INVALID_PIN");
  for (const weak of ["0000", "1111", "9999", "1234", "4321", "0123", "2580"]) throwsCode(() => assertValidNewPin(weak), "WEAK_PIN");
});

test("empreinte du PIN : stable, liée au numéro, au PIN et au secret ; ne contient jamais le PIN", () => {
  const a = derivePassword("+24177123456", "2468");
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(derivePassword("+24177123456", "2468"), a);
  assert.notEqual(derivePassword("+24177123457", "2468"), a);
  assert.notEqual(derivePassword("+24177123456", "2469"), a);
  process.env.PIN_PEPPER = "autre-secret-0123456789-0123456789-abcdef";
  assert.notEqual(derivePassword("+24177123456", "2468"), a);
  process.env.PIN_PEPPER = "test-pepper-0123456789-0123456789-abcdef-xyz";
  assert.equal(derivePassword("+24177123456", "2468"), a);
});

test("secret PIN_PEPPER absent ou trop court : refus net, pas de repli silencieux", () => {
  const saved = process.env.PIN_PEPPER;
  for (const v of [undefined, "", "court"]) {
    if (v === undefined) delete process.env.PIN_PEPPER; else process.env.PIN_PEPPER = v;
    assert.throws(() => derivePassword("+24177123456", "2468"), /PIN_PEPPER/);
  }
  process.env.PIN_PEPPER = saved;
});

test("code d'accès : 8 caractères lisibles, saisie tolérante, empreinte propre à chaque personne", () => {
  for (let i = 0; i < 200; i++) assert.match(generateAccessCode(), /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
  assert.equal(formatAccessCode("ABCDEFGH"), "ABCD-EFGH");
  assert.equal(normalizeAccessCode(" abcd-efgh "), "ABCDEFGH");
  const h = hashAccessCode("user-1", "ABCD-EFGH");
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(hashAccessCode("user-1", "abcdefgh"), h);
  assert.notEqual(hashAccessCode("user-2", "ABCD-EFGH"), h);
  assert.notEqual(hashAccessCode("user-1", "ABCD-EFGJ"), h);
  assert.equal(new Set(Array.from({ length: 500 }, generateAccessCode)).size, 500);
});

test("verrouillage : rien avant la 5e erreur, puis 15 min, 30 min, 1 h, 2 h… plafonné à 24 h", () => {
  for (const n of [0, 1, 2, 3, 4, 6, 7, 9, 11]) assert.equal(lockMsForFailures(n), 0, String(n));
  assert.equal(lockMsForFailures(5), 15 * MIN);
  assert.equal(lockMsForFailures(10), 30 * MIN);
  assert.equal(lockMsForFailures(15), 60 * MIN);
  assert.equal(lockMsForFailures(20), 120 * MIN);
  assert.equal(lockMsForFailures(40), 24 * 60 * MIN);
  assert.equal(lockMsForFailures(500), 24 * 60 * MIN);
});

test("code de mise en route administrateur : exige 16 caractères, insensible à la casse et aux tirets", () => {
  const saved = process.env.ADMIN_SETUP_CODE;
  delete process.env.ADMIN_SETUP_CODE;
  assert.equal(matchesAdminSetupCode("anything-at-all-1234"), false);
  process.env.ADMIN_SETUP_CODE = "court";
  assert.equal(matchesAdminSetupCode("court"), false);
  process.env.ADMIN_SETUP_CODE = "Mise-en-route-2026-ABC";
  assert.equal(matchesAdminSetupCode("mise en route 2026 abc"), true);
  assert.equal(matchesAdminSetupCode("mise-en-route-2026-abd"), false);
  if (saved === undefined) delete process.env.ADMIN_SETUP_CODE; else process.env.ADMIN_SETUP_CODE = saved;
});
