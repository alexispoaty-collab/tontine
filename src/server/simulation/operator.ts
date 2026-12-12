import type { Db } from "../db-types";
import { DomainError } from "../errors";
import { simulationEnabled } from "./clock";

// L'opérateur d'une démonstration : administrateur de la plateforme (compte réel, jamais un personnage),
// sur un site où l'interrupteur SIMULATION_ENABLED est activé.
export async function isOperator(db: Db, userId: string): Promise<boolean> {
  if (!simulationEnabled()) return false;
  const u = await db.user.findUnique({ where: { id: userId }, select: { platformRole: true, simulationId: true } });
  return !!u && u.platformRole === "ADMIN" && u.simulationId === null;
}

export async function assertOperator(db: Db, userId: string) {
  if (!simulationEnabled()) throw new DomainError("SIMULATION_DISABLED", "Le mode démonstration est désactivé sur ce site.");
  if (!(await isOperator(db, userId))) throw new DomainError("FORBIDDEN", "Réservé à l'administrateur de la plateforme.");
}

// L'opérateur ne manipule que ses propres simulations.
export async function assertOwner(db: Db, userId: string, simulationId: string) {
  await assertOperator(db, userId);
  const sim = await db.simulation.findUnique({ where: { id: simulationId } });
  if (!sim || sim.ownerId !== userId) throw new DomainError("NOT_FOUND", "Simulation introuvable.");
  return sim;
}
