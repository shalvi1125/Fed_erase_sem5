/**
 * Training progress, read only from a training job's recorded events (no estimates):
 * fl.round_started / fl.client_update / fl.round_aggregated per round, then
 * model.version_created and the final job.<status>.
 */

export interface TrainingEvent {
  id: number;
  type: string;
  ts: string;
  payload: Record<string, unknown>;
}

export interface ClientUpdateView {
  clientId: string;
  numSamples: number | null;
  trainAccuracy: number | null;
  trainLoss: number | null;
}

export interface TrainingRound {
  round: number;
  participants: string[];
  /** Validation accuracy of the aggregated global model after this round. */
  valAccuracy: number | null;
  startedAt: string | null;
  aggregatedAt: string | null;
  /** Client updates this viewer may see (a hospital admin sees only its own). */
  clients: ClientUpdateView[];
}

export interface TrainingView {
  rounds: TrainingRound[];
  /** Rounds whose aggregation was recorded. */
  completed: number;
  /** A round that started but is not aggregated yet. */
  current: number | null;
  total: number | null;
  version: { version: number; testAccuracy: number | null } | null;
  outcome: "succeeded" | "failed" | "interrupted" | null;
  error: string | null;
}

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

export function readTraining(events: readonly TrainingEvent[], total: number | null): TrainingView {
  const rounds = new Map<number, TrainingRound>();
  const at = (round: number): TrainingRound => {
    let entry = rounds.get(round);
    if (!entry) {
      entry = { round, participants: [], valAccuracy: null, startedAt: null, aggregatedAt: null, clients: [] };
      rounds.set(round, entry);
    }
    return entry;
  };
  let version: TrainingView["version"] = null;
  let outcome: TrainingView["outcome"] = null;
  let error: string | null = null;

  for (const event of [...events].sort((a, b) => a.id - b.id)) {
    const p = event.payload;
    const round = num(p.round);
    if (event.type === "fl.round_started" && round !== null) {
      const entry = at(round);
      entry.startedAt = event.ts;
      entry.participants = strings(p.participants);
    } else if (event.type === "fl.client_update" && round !== null && typeof p.client_id === "string") {
      at(round).clients.push({
        clientId: p.client_id,
        numSamples: num(p.num_samples),
        trainAccuracy: num(p.train_accuracy),
        trainLoss: num(p.train_loss),
      });
    } else if (event.type === "fl.round_aggregated" && round !== null) {
      const entry = at(round);
      entry.aggregatedAt = event.ts;
      entry.valAccuracy = num(p.val_accuracy);
      if (entry.participants.length === 0) entry.participants = strings(p.participants);
    } else if (event.type === "model.version_created") {
      const v = num(p.version);
      if (v !== null) version = { version: v, testAccuracy: num(p.test_accuracy) };
    } else if (event.type === "job.succeeded" || event.type === "job.failed" || event.type === "job.interrupted") {
      outcome = event.type.slice(4) as TrainingView["outcome"];
      if (typeof p.error === "string") error = p.error;
    }
  }

  const sorted = [...rounds.values()].sort((a, b) => a.round - b.round);
  const completed = sorted.filter((r) => r.aggregatedAt !== null).length;
  const open = sorted.filter((r) => r.startedAt !== null && r.aggregatedAt === null);
  const current = outcome === null && open.length > 0 ? open[open.length - 1]!.round : null;
  return { rounds: sorted, completed, current, total, version, outcome, error };
}

/** Total rounds: queued with the job (params.rounds), else the finished result. */
export function totalRounds(job: { params: Record<string, unknown>; result?: Record<string, unknown> | null }): number | null {
  return num(job.params.rounds) ?? num(job.result?.rounds);
}
