"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireRealUser } from "@/server/session";
import { DomainError } from "@/server/errors";
import type { ActionResult } from "@/components/action-form";
import type { Frequency, PayoutMode } from "@/generated/prisma/client";
import { SIM_COOKIE, resolveIncarnation } from "@/server/simulation/incarnation";
import {
  advanceClock, createSimulation, deleteSimulation, payCurrentCycle, payoutCurrentCycle, playCycle, playRemainingCycles,
  type AdvanceTarget,
} from "@/server/simulation/service";
import { formatDateTime, formatFcfa } from "@/lib/format";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const int = (f: FormData, k: string) => {
  const v = s(f, k).replace(/[\s .]/g, "");
  return v === "" ? 0 : Number(v);
};
// Redirection interne uniquement : jamais vers un autre site.
const safeNext = (n: string, fallback = "/tontines") => (n.startsWith("/") && !n.startsWith("//") ? n : fallback);

// Toutes ces actions sont réservées à l'opérateur : l'utilisateur RÉEL de la session (jamais un personnage incarné).
// Les fonctions de service revérifient en plus l'interrupteur, le rôle administrateur et la propriété de la simulation.
async function operate(fn: (ownerId: string) => Promise<ActionResult>): Promise<ActionResult> {
  const real = await requireRealUser();
  try {
    return await fn(real.id);
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, message: e.message };
    console.error("[simulation]", e);
    return { ok: false, message: "Erreur inattendue. Réessayez dans un instant." };
  }
}

const refresh = () => revalidatePath("/", "layout");

export async function createSimulationAction(_: ActionResult, f: FormData) {
  return operate(async (ownerId) => {
    const frequency = s(f, "frequency");
    const payoutMode = s(f, "payoutMode");
    if (!["WEEKLY", "BIWEEKLY", "MONTHLY"].includes(frequency) || !["DRAW", "MANUAL"].includes(payoutMode)) {
      throw new DomainError("INVALID_INPUT", "Rythme ou ordre de passage invalide.");
    }
    const r = await createSimulation(prisma, {
      ownerId, name: s(f, "name"), memberCount: int(f, "memberCount"), amount: int(f, "amount"),
      frequency: frequency as Frequency, payoutMode: payoutMode as PayoutMode,
      beneficiaryContributes: f.get("beneficiaryContributes") === "on",
      penaltyAmount: int(f, "penaltyAmount"), penaltyGraceDays: int(f, "penaltyGraceDays"),
      activate: f.get("activate") === "on", firstDueInDays: int(f, "firstDueInDays"),
    });
    refresh();
    return { ok: true, message: "Simulation créée.", redirectTo: `/simulation/${r.simulationId}` };
  });
}

// L'opérateur prend la place d'un personnage fictif. Le cookie ne fait que désigner le personnage :
// le serveur revérifie à chaque requête que l'opérateur en est bien propriétaire (voir resolveIncarnation).
export async function incarnateAction(_: ActionResult, f: FormData) {
  return operate(async (ownerId) => {
    const target = await resolveIncarnation(prisma, ownerId, s(f, "userId"));
    if (!target) throw new DomainError("NOT_FOUND", "Personnage introuvable.");
    (await cookies()).set(SIM_COOKIE, target.id, {
      httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 8 * 3600,
    });
    refresh();
    return { ok: true, message: `Vous agissez maintenant comme ${target.name}.`, redirectTo: safeNext(s(f, "next")) };
  });
}

export async function leaveSimulationAction(_: ActionResult, f: FormData) {
  return operate(async () => {
    (await cookies()).delete(SIM_COOKIE);
    refresh();
    return { ok: true, message: "Vous êtes revenu à votre propre compte.", redirectTo: safeNext(s(f, "next"), "/simulation") };
  });
}

export async function advanceAction(_: ActionResult, f: FormData) {
  return operate(async (ownerId) => {
    const mode = s(f, "mode");
    // Date choisie : midi, heure de Libreville (UTC+1).
    const target: AdvanceTarget = mode === "next" ? { nextEvent: true } : mode === "date" ? { to: new Date(`${s(f, "date")}T11:00:00Z`) } : { days: int(f, "days") };
    const r = await advanceClock(prisma, { ownerId, simulationId: s(f, "simulationId"), target });
    refresh();
    return { ok: true, message: `Nous sommes le ${formatDateTime(r.now)}. ${r.reminders.created} relance(s) préparée(s), ${r.penalties.applied} pénalité(s) appliquée(s).` };
  });
}

const scenarioIds = (f: FormData) => ({ simulationId: s(f, "simulationId"), tontineId: s(f, "tontineId") });

export async function payCycleAction(_: ActionResult, f: FormData) {
  return operate(async (ownerId) => {
    const r = await payCurrentCycle(prisma, { ownerId, ...scenarioIds(f), unpaid: int(f, "unpaid") });
    refresh();
    return { ok: true, message: `Tour ${r.cycleNumber} : ${r.paid} paiement(s) déclaré(s) puis validé(s)${r.unpaid > 0 ? `, ${r.unpaid} membre(s) n'ont pas payé` : ""}.` };
  });
}

export async function payoutAction(_: ActionResult, f: FormData) {
  return operate(async (ownerId) => {
    const r = await payoutCurrentCycle(prisma, { ownerId, ...scenarioIds(f) });
    refresh();
    const gap = r.shortfall > 0 ? ` Collecte incomplète : il manquait ${formatFcfa(r.shortfall)}.` : "";
    return { ok: true, message: `Tour ${r.cycleNumber} remis et confirmé.${gap}${r.completed ? " La tontine est terminée." : " Le tour suivant est ouvert."}` };
  });
}

export async function playCycleAction(_: ActionResult, f: FormData) {
  return operate(async (ownerId) => {
    const r = await playCycle(prisma, { ownerId, ...scenarioIds(f) });
    refresh();
    return { ok: true, message: `Tour ${r.cycleNumber} joué : ${r.paid} paiement(s), cagnotte remise et confirmée.${r.completed ? " La tontine est terminée." : ""}` };
  });
}

export async function playAllAction(_: ActionResult, f: FormData) {
  return operate(async (ownerId) => {
    const r = await playRemainingCycles(prisma, { ownerId, ...scenarioIds(f) });
    refresh();
    return { ok: true, message: `${r.played} tour(s) joué(s). La tontine est terminée.` };
  });
}

export async function deleteSimulationAction(_: ActionResult, f: FormData) {
  const r = await operate(async (ownerId) => {
    if (f.get("confirm") !== "on") throw new DomainError("CONFIRM_REQUIRED", "Cochez la case pour confirmer la suppression.");
    await deleteSimulation(prisma, { ownerId, simulationId: s(f, "simulationId") });
    (await cookies()).delete(SIM_COOKIE);
    return { ok: true, message: "Simulation supprimée." };
  });
  // Redirection côté serveur : la page courante (la simulation supprimée) ne doit pas être rafraîchie avant de partir.
  if (r?.ok) {
    revalidatePath("/", "layout");
    redirect("/simulation");
  }
  return r;
}
