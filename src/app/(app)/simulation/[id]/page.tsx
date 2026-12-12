import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { getOperatorUser } from "@/server/session";
import { ActionForm } from "@/components/action-form";
import { ROLE_LABEL, formatDate, formatDateTime, formatFcfa, todayIso } from "@/lib/format";
import { nextEvent } from "@/server/simulation/service";
import {
  advanceAction, deleteSimulationAction, incarnateAction, payCycleAction, payoutAction, playAllAction, playCycleAction,
} from "../actions";

export const dynamic = "force-dynamic";

const STATUS = { DRAFT: "En préparation", ACTIVE: "En cours", COMPLETED: "Terminée", CANCELLED: "Annulée" } as const;
const RANK = { PRESIDENT: 0, TREASURER: 1, MEMBER: 2 } as const;
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export default async function SimulationConsole({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const op = await getOperatorUser();
  if (!op) notFound();
  const sim = await prisma.simulation.findFirst({
    where: { id, ownerId: op.id },
    include: {
      users: { include: { memberships: { select: { role: true, tontineId: true } } }, orderBy: { createdAt: "asc" } },
      tontines: {
        orderBy: { createdAt: "asc" },
        include: { cycles: { orderBy: { cycleNumber: "asc" }, select: { cycleNumber: true, status: true, dueDate: true, totalCollected: true, totalExpected: true } } },
      },
    },
  });
  if (!sim) notFound();
  const next = await nextEvent(prisma, sim.id);
  const personas = sim.users
    .map((u) => ({ id: u.id, name: u.name, phone: u.phoneNumber, role: u.memberships[0]?.role ?? null }))
    .sort((a, b) => (a.role ? RANK[a.role] : 9) - (b.role ? RANK[b.role] : 9));
  const firstTontine = sim.tontines[0];
  const simId = <input type="hidden" name="simulationId" value={sim.id} />;

  return (
    <main className="page">
      <p className="small"><Link href="/simulation">Toutes les simulations</Link></p>
      <h1>{sim.name}</h1>
      <p className="muted small" style={{ marginTop: "0.3rem" }}>
        Date simulée : <strong style={{ color: "var(--ink)" }}>{formatDateTime(sim.simulatedNow)}</strong>. Les personnes et les montants sont fictifs.
      </p>

      <section className="section">
        <h2>Faire avancer le temps</h2>
        <p className="small muted" style={{ marginBottom: "0.75rem" }}>
          {next ? `Prochain événement : ${next.label}, le ${formatDateTime(next.at)}.` : "Aucun événement à venir : toutes les cotisations en attente sont payées."}
          {" "}On ne revient jamais en arrière : pour rejouer, créez une nouvelle simulation.
        </p>
        <div style={{ display: "grid", gap: "0.9rem" }}>
          {next && (
            <ActionForm action={advanceAction} submit="Avancer jusqu'au prochain événement">{simId}<input type="hidden" name="mode" value="next" /></ActionForm>
          )}
          <ActionForm action={advanceAction} submit="Avancer" tone="quiet">{simId}<input type="hidden" name="mode" value="days" />
            <label className="field"><span>De combien de jours</span>
              <select name="days" defaultValue="7">{[1, 3, 7, 15, 30, 60, 90].map((d) => <option key={d} value={d}>{d} jour{d > 1 ? "s" : ""}</option>)}</select>
            </label>
          </ActionForm>
          <ActionForm action={advanceAction} submit="Aller à cette date" tone="quiet">{simId}<input type="hidden" name="mode" value="date" />
            <label className="field"><span>Date</span><input type="date" name="date" min={todayIso(sim.simulatedNow)} required /></label>
          </ActionForm>
        </div>
      </section>

      {sim.tontines.map((t) => {
        const current = t.cycles.find((c) => c.status === "COLLECTING" || c.status === "PAYOUT_DECLARED");
        const tid = <input type="hidden" name="tontineId" value={t.id} />;
        const maxUnpaid = Math.max(1, Math.min(4, t.cycles.length - 2));
        return (
          <section className="section" key={t.id}>
            <h2>{t.name}</h2>
            <p className="small muted" style={{ marginBottom: "0.75rem" }}>
              {STATUS[t.status]}. {formatFcfa(t.contributionAmount)} par membre, première échéance le {formatDate(t.startDate)}.
              {current ? ` Tour en cours : ${current.cycleNumber} sur ${t.cycles.length}, ${formatFcfa(current.totalCollected)} collectés sur ${formatFcfa(current.totalExpected)}.` : ""}
            </p>
            {t.status === "ACTIVE" ? (
              <div style={{ display: "grid", gap: "0.9rem" }}>
                <ActionForm action={playCycleAction} submit="Jouer le tour en cours" tone="primary">{simId}{tid}</ActionForm>
                <ActionForm action={playAllAction} submit="Jouer toute la tontine (film accéléré)" tone="quiet">{simId}{tid}</ActionForm>
                <details>
                  <summary>Scénarios pas à pas</summary>
                  <div style={{ display: "grid", gap: "0.9rem", marginTop: "0.75rem" }}>
                    <ActionForm action={payCycleAction} submit="Faire payer les membres" tone="quiet">{simId}{tid}
                      <label className="field"><span>Membres qui ne paient pas (retard)</span>
                        <select name="unpaid" defaultValue="0">{Array.from({ length: maxUnpaid + 1 }, (_, n) => <option key={n} value={n}>{n}</option>)}</select>
                      </label>
                    </ActionForm>
                    <ActionForm action={payoutAction} submit="Remettre la cagnotte et confirmer la réception" tone="quiet">{simId}{tid}</ActionForm>
                  </div>
                </details>
              </div>
            ) : t.status === "DRAFT" ? (
              <p className="small muted">Tontine en préparation : incarnez le président pour ajouter des membres (numéros fictifs de la forme +241 00 12 34 56), puis le trésorier pour l'ordre de passage, et activez-la.</p>
            ) : null}
            <ol className="rows" style={{ marginTop: "0.9rem" }}>
              {t.cycles.map((c) => (
                <li key={c.cycleNumber}>
                  <span>Tour {c.cycleNumber}<span className="small muted" style={{ display: "block" }}>{formatDate(c.dueDate)}, {formatFcfa(c.totalCollected)} / {formatFcfa(c.totalExpected)}</span></span>
                  <span className={`chip ${c.status === "PAID_OUT" ? "chip-paid" : ""}`}>{{ PENDING: "À venir", COLLECTING: "En cours", PAYOUT_DECLARED: "Remise à confirmer", PAID_OUT: "Remis" }[c.status]}</span>
                </li>
              ))}
            </ol>
          </section>
        );
      })}

      <section className="section">
        <h2>Personnages</h2>
        <p className="small muted" style={{ marginBottom: "0.5rem" }}>Incarnez un personnage pour voir l'application avec ses yeux. Un bandeau orange reste affiché, avec le changement de personnage et l'avance du temps.</p>
        <ul className="rows">
          {personas.map((p) => (
            <li key={p.id}>
              <span>{p.name}<span className="small muted" style={{ display: "block" }}>{p.phone}{p.role ? `, ${cap(ROLE_LABEL[p.role].toLowerCase())}` : ""}</span></span>
              <ActionForm action={incarnateAction} submit="Incarner" tone="quiet" className="inline">
                <input type="hidden" name="userId" value={p.id} /><input type="hidden" name="next" value={firstTontine ? `/tontines/${firstTontine.id}` : "/tontines"} />
              </ActionForm>
            </li>
          ))}
        </ul>
      </section>

      <section className="section">
        <h2>Supprimer cette simulation</h2>
        <p className="small muted" style={{ marginBottom: "0.5rem" }}>Efface les personnages, la tontine et tout son historique. Les vraies données ne sont pas concernées.</p>
        <ActionForm action={deleteSimulationAction} submit="Supprimer la simulation" tone="danger">{simId}
          <label className="check"><input type="checkbox" name="confirm" /> Je confirme la suppression définitive</label>
        </ActionForm>
      </section>
    </main>
  );
}
