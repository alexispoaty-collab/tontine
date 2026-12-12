import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { SIM_COOKIE, resolveIncarnation } from "./simulation/incarnation";
import { isOperator } from "./simulation/operator";

export type AppUser = { id: string; name: string; simulationId: string | null };

// L'utilisateur de la session, tel qu'authentifié par Better Auth : toujours une vraie personne.
export async function getRealUser(): Promise<AppUser | null> {
  const s = await auth.api.getSession({ headers: await headers() });
  return s?.user ? { id: s.user.id, name: s.user.name, simulationId: null } : null;
}

export async function requireRealUser() {
  const u = await getRealUser();
  if (!u) redirect("/connexion");
  return u;
}

// L'utilisateur « effectif » : le personnage fictif incarné par l'opérateur d'une démonstration, sinon l'utilisateur réel.
// Toutes les pages et toutes les actions passent par ici : c'est l'unique point où l'incarnation s'applique.
export async function getUser(): Promise<AppUser | null> {
  const real = await getRealUser();
  if (!real) return null;
  const asId = (await cookies()).get(SIM_COOKIE)?.value;
  return (await resolveIncarnation(prisma, real.id, asId)) ?? real;
}

export async function requireUser() {
  const u = await getUser();
  if (!u) redirect("/connexion");
  return u;
}

// Pour les écrans et actions réservés à l'opérateur : l'utilisateur RÉEL, jamais un personnage incarné.
export async function getOperatorUser() {
  const real = await getRealUser();
  return real && (await isOperator(prisma, real.id)) ? real : null;
}
