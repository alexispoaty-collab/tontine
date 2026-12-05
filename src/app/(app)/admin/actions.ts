"use server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/server/session";
import { DomainError } from "@/server/errors";
import { issueAccessCode } from "@/server/accounts";
import { normalizePhone } from "@/lib/phone";
import { accessCodeText, whatsappLink } from "@/server/notifications/whatsapp-link";
import type { ActionResult } from "@/components/action-form";

// Code d'accès émis par l'administrateur de la plateforme pour un numéro déjà enregistré.
export async function adminIssueCodeAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  const user = await requireUser();
  try {
    const me = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { platformRole: true } });
    if (me.platformRole !== "ADMIN") throw new DomainError("FORBIDDEN", "Réservé à l'administrateur de la plateforme.");
    const phone = normalizePhone(String(f.get("phone") ?? ""));
    const target = phone ? await prisma.user.findUnique({ where: { phoneNumber: phone } }) : null;
    if (!target) throw new DomainError("NOT_FOUND", "Numéro inconnu. Une personne nouvelle peut créer son compte depuis la page de connexion.");
    const r = await issueAccessCode(prisma, { actorUserId: user.id, targetUserId: target.id });
    return {
      ok: true,
      message: `Code d'accès de ${r.name} : ${r.code}. Valable 72 heures, il ne sera plus affiché.`,
      href: whatsappLink(r.phone, accessCodeText({ memberName: r.name, code: r.code, appUrl: process.env.BETTER_AUTH_URL ?? "" })),
      hrefLabel: "Envoyer par WhatsApp",
    };
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, message: e.message };
    console.error("[admin]", e);
    return { ok: false, message: "Erreur inattendue. Réessayez dans un instant." };
  }
}
