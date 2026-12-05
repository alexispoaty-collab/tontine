import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireUser } from "@/server/session";
import { ActionForm } from "@/components/action-form";
import { adminIssueCodeAction } from "../actions";

export const dynamic = "force-dynamic";

export default async function AdminAcces() {
  const user = await requireUser();
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { platformRole: true } });
  if (me?.platformRole !== "ADMIN") notFound();
  return (
    <main className="page">
      <h1>Codes d’accès</h1>
      <p className="muted small" style={{ marginTop: "0.3rem", marginBottom: "1rem" }}>
        Pour un PIN oublié que le responsable de la tontine ne peut pas réinitialiser (la personne appartient à plusieurs tontines), ou pour un compte administrateur.
        Vérifiez l’identité de la personne avant d’envoyer le code.
      </p>
      <ActionForm action={adminIssueCodeAction} submit="Générer un code">
        <label className="field"><span>Numéro de téléphone</span><input name="phone" type="tel" defaultValue="+241 " required /></label>
      </ActionForm>
    </main>
  );
}
