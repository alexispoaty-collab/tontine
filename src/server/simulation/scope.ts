// Périmètre d'une opération temporelle (cron, relances, pénalités) : le réel, ou un bac à sable précis.
// Le périmètre par défaut est le réel : une tontine de simulation n'est jamais touchée par le cron de production,
// et la production n'est jamais touchée par l'horloge d'une simulation.
export type Scope = { simulationId: string | null };
export const REAL_SCOPE: Scope = { simulationId: null };
