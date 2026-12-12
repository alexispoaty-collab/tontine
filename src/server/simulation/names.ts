import { randomInt } from "node:crypto";

// Prénoms et noms courants, assemblés au hasard pour les personnages fictifs. Prénoms tous distincts dans une simulation,
// pour que la liste des personnages reste lisible pendant une démonstration.
const FIRST = [
  "Marie", "Jean", "Sylvie", "Patrick", "Estelle", "Rodrigue", "Nadège", "Hervé", "Chantal", "Brice", "Josiane", "Armand",
  "Prisca", "Médard", "Fabrice", "Laurette", "Désiré", "Clarisse", "Thierry", "Mireille", "Parfait", "Solange", "Landry", "Berthe",
];
const LAST = [
  "Mba", "Obame", "Nzamba", "Ndong", "Moussavou", "Mintsa", "Bivigou", "Ondo", "Nguema", "Mavoungou", "Ntoutoume", "Essono",
  "Mengue", "Boussougou", "Mouketou", "Ekomi", "Ovono", "Mounguengui", "Assoumou", "Ngoua",
];
const pick = <T,>(a: T[]) => a[randomInt(a.length)];

export function fictiveNames(n: number): string[] {
  const used = new Set<string>();
  const out: string[] = [];
  while (out.length < n) {
    const first = pick(FIRST);
    if (used.has(first)) continue;
    used.add(first);
    out.push(`${first} ${pick(LAST)}`);
  }
  return out;
}

// Numéros +241 00 xx xx xx (voir isFictivePhone).
export function candidatePhones(n: number): string[] {
  const set = new Set<string>();
  while (set.size < n) set.add(`+24100${String(randomInt(1_000_000)).padStart(6, "0")}`);
  return [...set];
}
