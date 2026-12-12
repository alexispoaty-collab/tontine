import type { Db } from "../db-types";
import { nextEvent } from "./service";

const RANK = { PRESIDENT: 0, TREASURER: 1, MEMBER: 2 } as const;

// Données du bandeau affiché pendant qu'un personnage est incarné.
export async function loadSimulationBar(db: Db, actor: { id: string; simulationId: string }) {
  const sim = await db.simulation.findUnique({
    where: { id: actor.simulationId },
    include: {
      users: { include: { memberships: { select: { role: true } } }, orderBy: { createdAt: "asc" } },
      tontines: { select: { id: true }, orderBy: { createdAt: "asc" }, take: 1 },
    },
  });
  if (!sim) return null;
  const personas = sim.users
    .map((u) => ({ id: u.id, name: u.name, role: u.memberships[0]?.role ?? null }))
    .sort((a, b) => (a.role ? RANK[a.role] : 9) - (b.role ? RANK[b.role] : 9));
  return {
    simulation: { id: sim.id, name: sim.name, simulatedNow: sim.simulatedNow },
    personas,
    actor: personas.find((p) => p.id === actor.id) ?? null,
    tontineId: sim.tontines[0]?.id ?? null,
    next: await nextEvent(db, sim.id),
  };
}
export type SimulationBarData = NonNullable<Awaited<ReturnType<typeof loadSimulationBar>>>;
