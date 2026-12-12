import type { Db } from "../db-types";
import type { Scope } from "./scope";

export type Clock = { now: Date; scope: Scope };

// Le mode démonstration n'existe que si l'interrupteur est activé sur ce site (désactivé par défaut).
export const simulationEnabled = () => process.env.SIMULATION_ENABLED === "true";

// Horloge d'une tontine : l'heure réelle, ou l'heure fictive de sa simulation.
// C'est le seul endroit où une tontine apprend quelle heure il est.
export async function clockOfTontine(db: Db, tontineId: string): Promise<Clock> {
  const t = await db.tontine.findUnique({
    where: { id: tontineId },
    select: { simulationId: true, simulation: { select: { simulatedNow: true } } },
  });
  return { now: t?.simulation?.simulatedNow ?? new Date(), scope: { simulationId: t?.simulationId ?? null } };
}
