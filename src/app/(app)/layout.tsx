import Link from "next/link";
import { getOperatorUser, requireUser } from "@/server/session";
import { SignOut } from "@/components/sign-out";
import { SimulationBar } from "@/components/simulation-bar";
import { prisma } from "@/lib/db";
import { loadSimulationBar } from "@/server/simulation/bar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const bar = user.simulationId ? await loadSimulationBar(prisma, { id: user.id, simulationId: user.simulationId }) : null;
  const operator = bar ? null : await getOperatorUser(); // lien vers la console, pour l'administrateur quand le mode démonstration est activé
  return (
    <>
      {bar && <SimulationBar bar={bar} />}
      <header className="page" style={{ paddingBottom: 0, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Link href="/tontines" style={{ fontWeight: 700, textDecoration: "none" }}>Tontine</Link>
        <span className="small muted" style={{ display: "flex", gap: "0.6rem", alignItems: "center" }}>
          {operator && <Link href="/simulation">Démo</Link>}{user.name}<SignOut />
        </span>
      </header>
      {children}
    </>
  );
}
