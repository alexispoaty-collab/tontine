import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { ROLE_LABEL, formatDateTime } from "@/lib/format";
import type { SimulationBarData } from "@/server/simulation/bar";
import { advanceAction, incarnateAction, leaveSimulationAction } from "@/app/(app)/simulation/actions";

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

// Bandeau permanent pendant une démonstration : rappelle que tout est fictif, affiche la date simulée,
// permet de changer de personnage et de faire avancer le temps sans quitter l'écran de la tontine.
export function SimulationBar({ bar }: { bar: SimulationBarData }) {
  const { simulation: sim, personas, actor, tontineId, next } = bar;
  const here = tontineId ? `/tontines/${tontineId}` : "/tontines";
  return (
    <div className="sim-bar" role="region" aria-label="Mode démonstration">
      <details>
        <summary>
          <strong>DÉMONSTRATION</strong> · {formatDateTime(sim.simulatedNow)} · {actor ? `${actor.name}${actor.role ? ` (${ROLE_LABEL[actor.role].toLowerCase()})` : ""}` : "personnage"}
        </summary>
        <div className="sim-panel">
          <p className="small">Les personnes, les montants et la date sont fictifs. Rien de ce que vous faites ici ne touche aux vraies tontines.</p>

          <ActionForm action={incarnateAction} submit="Changer de personnage" tone="quiet">
            <input type="hidden" name="next" value={here} />
            <label className="field"><span>Agir comme</span>
              <select name="userId" defaultValue={actor?.id}>
                {personas.map((p) => <option key={p.id} value={p.id}>{p.name}{p.role ? ` (${ROLE_LABEL[p.role].toLowerCase()})` : ""}</option>)}
              </select>
            </label>
          </ActionForm>

          <div className="sim-row">
            {next && (
              <ActionForm action={advanceAction} submit={`Avancer jusqu'à : ${next.label}`} tone="primary">
                <input type="hidden" name="simulationId" value={sim.id} /><input type="hidden" name="mode" value="next" />
              </ActionForm>
            )}
            <ActionForm action={advanceAction} submit="+ 7 jours" tone="quiet">
              <input type="hidden" name="simulationId" value={sim.id} /><input type="hidden" name="mode" value="days" /><input type="hidden" name="days" value="7" />
            </ActionForm>
            <ActionForm action={advanceAction} submit="+ 30 jours" tone="quiet">
              <input type="hidden" name="simulationId" value={sim.id} /><input type="hidden" name="mode" value="days" /><input type="hidden" name="days" value="30" />
            </ActionForm>
          </div>
          {next && <p className="small">Prochain événement : {next.label}, le {formatDateTime(next.at)}.</p>}

          <div className="sim-row">
            <Link className="btn btn-quiet" href={`/simulation/${sim.id}`} style={{ textDecoration: "none" }}>Console de la simulation</Link>
            <ActionForm action={leaveSimulationAction} submit="Quitter le personnage" tone="quiet">
              <input type="hidden" name="next" value={`/simulation/${sim.id}`} />
            </ActionForm>
          </div>
          <p className="small muted">{cap(sim.name)}</p>
        </div>
      </details>
    </div>
  );
}
