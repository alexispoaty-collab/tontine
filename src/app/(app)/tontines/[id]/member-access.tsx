import { ActionForm } from "@/components/action-form";
import { ROLE_LABEL } from "@/lib/format";
import type { TontineMember, User } from "@/generated/prisma/client";
import { issueAccessCodeAction } from "../actions";

type M = TontineMember & { user: User };

// Accès des membres : activation d'un compte ajouté, ou PIN oublié. Réservé au président et au trésorier.
// Le serveur refuse tout ce qui dépasse leurs droits ; cet écran n'affiche que les cas possibles à première vue.
export function MemberAccess({ tontineId, me, members }: { tontineId: string; me: TontineMember; members: M[] }) {
  if (me.role !== "PRESIDENT" && me.role !== "TREASURER") return null;
  const rows = members.filter((m) => m.userId !== me.userId && (me.role === "PRESIDENT" || m.role === "MEMBER"));
  if (rows.length === 0) return null;
  return (
    <section className="section">
      <h2>Accès des membres</h2>
      <p className="small muted" style={{ marginBottom: "0.5rem" }}>
        Pour activer le compte d’un membre ajouté, ou lui permettre de choisir un nouveau PIN s’il l’a oublié, générez un code et envoyez-le-lui par WhatsApp.
        Le code est valable 72 heures et ne sert qu’une fois.
      </p>
      <ul className="rows">
        {rows.map((m) => (
          <li key={m.id} style={{ alignItems: "flex-start" }}>
            <div style={{ flex: 1 }}>
              <strong>{m.user.name}</strong>
              <span className="small muted" style={{ display: "block" }}>
                {m.user.phoneNumber}{m.role !== "MEMBER" ? `, ${ROLE_LABEL[m.role].toLowerCase()}` : ""}
              </span>
              <span className={`chip ${m.user.pinSetAt ? "chip-paid" : "chip-late"}`} style={{ marginTop: "0.3rem" }}>
                {m.user.pinSetAt ? "Compte activé" : "En attente d'activation"}
              </span>
            </div>
            <ActionForm action={issueAccessCodeAction} submit={m.user.pinSetAt ? "Nouveau code (PIN oublié)" : "Générer un code"} tone="quiet" className="inline">
              <input type="hidden" name="tontineId" value={tontineId} />
              <input type="hidden" name="userId" value={m.userId} />
            </ActionForm>
          </li>
        ))}
      </ul>
    </section>
  );
}
