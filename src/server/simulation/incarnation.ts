import type { Db } from "../db-types";
import { simulationEnabled } from "./clock";

export const SIM_COOKIE = "sim_as";

// L'opérateur « incarne » un personnage fictif : un cookie désigne le personnage, mais seul le serveur décide.
// Le personnage n'est retenu que si TOUTES les conditions suivantes sont vraies à chaque requête :
//  - l'interrupteur est activé ; - le visiteur est connecté pour de vrai (session réelle) ;
//  - ce visiteur est administrateur de la plateforme, non fictif ; - il est propriétaire de la simulation du personnage.
// Un cookie falsifié ou périmé ne donne donc accès à rien.
export async function resolveIncarnation(db: Db, realUserId: string, targetUserId: string | undefined) {
  if (!simulationEnabled() || !targetUserId) return null;
  return db.user.findFirst({
    where: {
      id: targetUserId,
      simulationId: { not: null },
      simulation: { owner: { id: realUserId, platformRole: "ADMIN", simulationId: null } },
    },
    select: { id: true, name: true, simulationId: true },
  });
}
