"use server";
import { prisma } from "@/lib/db";
import { DomainError } from "@/server/errors";
import { loginWithPin, registerAccount, claimWithAccessCode } from "@/server/accounts";
import { credentialPort, signIn } from "@/server/auth-port";
import { tempEmailFor } from "@/lib/phone";
import { derivePassword } from "@/server/pin";
import { normalizePhone } from "@/server/tontine/setup";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const OK: ActionResult = { ok: true, message: "Connexion réussie…", redirectTo: "/tontines" };

async function guard(fn: () => Promise<ActionResult>): Promise<ActionResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, message: e.message };
    console.error("[connexion]", e);
    return { ok: false, message: "Erreur inattendue. Réessayez dans un instant." };
  }
}

function samePin(f: FormData) {
  if (s(f, "pin") !== s(f, "pinConfirm")) throw new DomainError("PIN_MISMATCH", "Les deux PIN ne sont pas identiques.");
  return s(f, "pin");
}

// Ouvre la session juste après une activation ou une création : l'empreinte vient d'être écrite.
async function openSession(phoneRaw: string, pin: string) {
  const phone = normalizePhone(phoneRaw);
  const ok = await signIn(tempEmailFor(phone), derivePassword(phone, pin));
  if (!ok) throw new DomainError("SIGNIN_FAILED", "Compte enregistré, mais la connexion a échoué. Connectez-vous avec votre numéro et votre PIN.");
}

export async function loginAction(_: ActionResult, f: FormData) {
  return guard(async () => {
    await loginWithPin(prisma, signIn, { phone: s(f, "phone"), pin: s(f, "pin") });
    return OK;
  });
}

export async function claimAction(_: ActionResult, f: FormData) {
  return guard(async () => {
    const pin = samePin(f);
    await claimWithAccessCode(prisma, credentialPort, { phone: s(f, "phone"), code: s(f, "code"), pin });
    await openSession(s(f, "phone"), pin);
    return OK;
  });
}

export async function registerAction(_: ActionResult, f: FormData) {
  return guard(async () => {
    const pin = samePin(f);
    await registerAccount(prisma, credentialPort, { name: s(f, "name"), phone: s(f, "phone"), pin });
    await openSession(s(f, "phone"), pin);
    return OK;
  });
}
