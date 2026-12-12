import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { getOperatorUser } from "@/server/session";
import { ActionForm } from "@/components/action-form";
import { formatDateTime } from "@/lib/format";
import { MAX_MEMBERS, MAX_SIMULATIONS, MIN_MEMBERS } from "@/server/simulation/service";
import { createSimulationAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function SimulationHome() {
  const op = await getOperatorUser();
  if (!op) notFound(); // mode désactivé, ou visiteur sans droit : l'écran n'existe pas
  const sims = await prisma.simulation.findMany({
    where: { ownerId: op.id }, orderBy: { createdAt: "desc" },
    include: { _count: { select: { users: true, tontines: true } } },
  });
  const counts = Array.from({ length: MAX_MEMBERS - MIN_MEMBERS + 1 }, (_, i) => MIN_MEMBERS + i);
  return (
    <main className="page">
      <h1>Mode démonstration</h1>
      <p className="muted small" style={{ margin: "0.4rem 0 1rem" }}>
        Créez une tontine fictive avec des membres fictifs, puis faites avancer le temps pour montrer le fonctionnement complet : cotisations, retards, relances, remise de la cagnotte.
        Chaque simulation a sa propre date, sans effet sur les vraies tontines. ({sims.length}/{MAX_SIMULATIONS} simulations)
      </p>

      {sims.length > 0 && (
        <ul className="rows" style={{ marginBottom: "1.5rem" }}>
          {sims.map((x) => (
            <li key={x.id}>
              <Link href={`/simulation/${x.id}`} style={{ textDecoration: "none", flex: 1 }}>
                <strong>{x.name}</strong>
                <span className="small muted" style={{ display: "block" }}>{x._count.users} personnages, date simulée : {formatDateTime(x.simulatedNow)}</span>
              </Link>
              <span className="chip chip-late">Fictif</span>
            </li>
          ))}
        </ul>
      )}

      <section className="section">
        <h2>Nouvelle simulation</h2>
        <ActionForm action={createSimulationAction} submit="Créer la simulation">
          <label className="field"><span>Nom de la tontine</span><input name="name" required minLength={2} maxLength={100} defaultValue="Tontine des collègues" /></label>
          <label className="field"><span>Nombre de membres</span>
            <select name="memberCount" defaultValue="6">{counts.map((n) => <option key={n} value={n}>{n}</option>)}</select>
          </label>
          <label className="field"><span>Cotisation par membre et par tour (FCFA)</span><input name="amount" inputMode="numeric" required defaultValue="25000" /></label>
          <label className="field"><span>Rythme</span>
            <select name="frequency" defaultValue="MONTHLY"><option value="MONTHLY">Chaque mois</option><option value="BIWEEKLY">Toutes les deux semaines</option><option value="WEEKLY">Chaque semaine</option></select>
          </label>
          <label className="field"><span>Ordre de passage</span>
            <select name="payoutMode" defaultValue="DRAW"><option value="DRAW">Tiré au sort à l'activation</option><option value="MANUAL">Fixé par le trésorier</option></select>
          </label>
          <label className="field"><span>Première échéance dans (jours)</span><input name="firstDueInDays" inputMode="numeric" defaultValue="10" required /></label>
          <label className="check"><input type="checkbox" name="activate" defaultChecked /> Activer la tontine tout de suite (sinon elle reste en préparation, pour montrer l'ajout des membres et l'activation)</label>
          <label className="check"><input type="checkbox" name="beneficiaryContributes" defaultChecked /> Le bénéficiaire cotise aussi à son propre tour</label>
          <details>
            <summary>Pénalité de retard (facultative)</summary>
            <div className="form" style={{ marginTop: "0.75rem" }}>
              <label className="field"><span>Montant de la pénalité (FCFA, 0 = aucune)</span><input name="penaltyAmount" inputMode="numeric" defaultValue="0" /></label>
              <label className="field"><span>Délai de grâce après l'échéance (jours)</span><input name="penaltyGraceDays" inputMode="numeric" defaultValue="0" /></label>
            </div>
          </details>
        </ActionForm>
      </section>
    </main>
  );
}
