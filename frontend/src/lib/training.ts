/**
 * Training progress, read only from a training job's recorded events: job.started,
 * fl.dataset and fl.client_ready (data loaded and split), fl.round_started /
 * fl.client_update / fl.round_aggregated per round, fl.reconstruction_checked, then
 * model.version_created and the final job.<status>. Jobs recorded before the data
 * events existed simply have no dataset or shares.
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

/** Federation-wide facts of the run's data (fl.dataset). */
export interface DatasetInfo {
  name: string;
  classNames: string[];
  channels: number | null;
  imageSize: number | null;
  trainSamples: number | null;
  valSamples: number | null;
  testSamples: number | null;
  /** Training samples per class, summed over the hospitals (as trained). */
  classCounts: number[];
  hospitals: number | null;
  rounds: number | null;
  localEpochs: number | null;
  batchSize: number | null;
  learningRate: number | null;
  optimizer: string | null;
  model: string | null;
}

/** One hospital's share of the training data (fl.client_ready; only its own for a hospital admin). */
export interface ClientShare {
  clientId: string;
  numSamples: number | null;
  classCounts: number[];
  joinRound: number | null;
  valSamples: number | null;
}

export interface ReconstructionCheck {
  records: number | null;
  maxAbsError: number | null;
  tolerance: number | null;
  passed: boolean;
}

export interface TrainingView {
  /** job.started was recorded. */
  started: boolean;
  dataset: DatasetInfo | null;
  clients: ClientShare[];
  reconstruction: ReconstructionCheck | null;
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
const numbers = (value: unknown): number[] => (Array.isArray(value) ? value.map(num).filter((v): v is number => v !== null) : []);
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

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
  let started = false;
  let dataset: DatasetInfo | null = null;
  let reconstruction: ReconstructionCheck | null = null;
  const clients = new Map<string, ClientShare>();

  for (const event of [...events].sort((a, b) => a.id - b.id)) {
    const p = event.payload;
    const round = num(p.round);
    if (event.type === "job.started") {
      started = true;
    } else if (event.type === "fl.dataset" && typeof p.name === "string") {
      dataset = {
        name: p.name,
        classNames: strings(p.class_names),
        channels: num(p.channels),
        imageSize: num(p.image_size),
        trainSamples: num(p.train_samples),
        valSamples: num(p.val_samples),
        testSamples: num(p.test_samples),
        classCounts: numbers(p.class_counts),
        hospitals: num(p.hospitals),
        rounds: num(p.rounds),
        localEpochs: num(p.local_epochs),
        batchSize: num(p.batch_size),
        learningRate: num(p.learning_rate),
        optimizer: text(p.optimizer),
        model: text(p.model),
      };
    } else if (event.type === "fl.client_ready" && typeof p.client_id === "string") {
      clients.set(p.client_id, {
        clientId: p.client_id,
        numSamples: num(p.num_samples),
        classCounts: numbers(p.class_counts),
        joinRound: num(p.join_round),
        valSamples: num(p.val_samples),
      });
    } else if (event.type === "fl.reconstruction_checked") {
      reconstruction = { records: num(p.records), maxAbsError: num(p.max_abs_error), tolerance: num(p.tolerance), passed: p.passed === true };
    } else if (event.type === "fl.round_started" && round !== null) {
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
  return {
    started,
    dataset,
    clients: [...clients.values()].sort((a, b) => a.clientId.localeCompare(b.clientId)),
    reconstruction,
    rounds: sorted,
    completed,
    current,
    total: total ?? dataset?.rounds ?? null,
    version,
    outcome,
    error,
  };
}

export type TrainingStage = "queued" | "preparing" | "training" | "checking" | "testing" | "done" | "failed";

/** The four visible steps of a run, in order; `stage` maps onto them. */
export const TRAINING_STEPS = ["preparing", "training", "checking", "testing"] as const;

/** Where the run is, from its events and the job's status (no guessing past them). */
export function trainingStage(view: TrainingView, status: string): TrainingStage {
  if (status === "failed" || status === "interrupted" || view.outcome === "failed" || view.outcome === "interrupted") return "failed";
  if (status === "succeeded" || view.outcome === "succeeded" || view.version !== null) return "done";
  if (!view.started && status === "queued") return "queued";
  if (view.reconstruction) return "testing";
  if (view.total !== null && view.completed >= view.total) return "checking";
  if (view.dataset || view.rounds.length > 0) return "training";
  return "preparing";
}

/** The step a failed run had reached (the one to mark as failed). */
export function reachedStep(view: TrainingView): (typeof TRAINING_STEPS)[number] {
  if (view.reconstruction) return "testing";
  if (view.total !== null && view.completed >= view.total) return "checking";
  if (view.dataset || view.rounds.length > 0) return "training";
  return "preparing";
}

/** Seconds from each finished round's start to its aggregation (measured). */
export function roundSeconds(view: TrainingView): number[] {
  return view.rounds
    .filter((r) => r.startedAt !== null && r.aggregatedAt !== null)
    .map((r) => (Date.parse(r.aggregatedAt!) - Date.parse(r.startedAt!)) / 1000)
    .filter((s) => Number.isFinite(s) && s >= 0);
}

/** Rough time left: mean measured round time x rounds still to run (null until one round finished). */
export function secondsLeft(view: TrainingView): number | null {
  const measured = roundSeconds(view);
  if (measured.length === 0 || view.total === null) return null;
  const mean = measured.reduce((a, b) => a + b, 0) / measured.length;
  return Math.max(0, (view.total - view.completed) * mean);
}

/** Total rounds: queued with the job (params.rounds), else the finished result. */
export function totalRounds(job: { params: Record<string, unknown>; result?: Record<string, unknown> | null }): number | null {
  return num(job.params.rounds) ?? num(job.result?.rounds);
}

export type NodeState = "idle" | "training" | "sent" | "absent";
export type ServerState = "idle" | "preparing" | "collecting" | "averaged" | "final";

export interface FederationNode {
  clientId: string;
  state: NodeState;
  /** This round's local training accuracy, when this viewer may see the update. */
  trainAccuracy: number | null;
  numSamples: number | null;
  joinRound: number | null;
}

export interface FederationFrame {
  /** The round on screen: the open one, else the last aggregated one. */
  round: number | null;
  server: ServerState;
  nodes: FederationNode[];
  /** Validation accuracy after the last aggregated round. */
  valAccuracy: number | null;
}

/**
 * What the federation diagram shows, strictly from recorded events: weights go out
 * once a round started, an update comes back only when its fl.client_update was
 * recorded (a hospital admin sees only its own, so other hospitals stay "training"
 * until the round is aggregated), and the server averages only after
 * fl.round_aggregated.
 */
export function federationFrame(view: TrainingView, stage: TrainingStage): FederationFrame {
  const shares = new Map(view.clients.map((c) => [c.clientId, c]));
  const ids = [...new Set([...view.clients.map((c) => c.clientId), ...view.rounds.flatMap((r) => r.participants)])].sort();
  const aggregated = [...view.rounds].reverse().find((r) => r.aggregatedAt !== null) ?? null;
  const open = view.current === null ? null : (view.rounds.find((r) => r.round === view.current) ?? null);
  const shown = open ?? aggregated;
  const node = (clientId: string, state: NodeState, trainAccuracy: number | null = null): FederationNode => ({
    clientId,
    state,
    trainAccuracy,
    numSamples: shares.get(clientId)?.numSamples ?? null,
    joinRound: shares.get(clientId)?.joinRound ?? null,
  });
  const valAccuracy = aggregated?.valAccuracy ?? null;
  if (!shown) {
    return { round: null, server: stage === "preparing" ? "preparing" : "idle", nodes: ids.map((id) => node(id, "idle")), valAccuracy };
  }
  const nodes = ids.map((id) => {
    if (!shown.participants.includes(id)) return node(id, "absent");
    const update = shown.clients.find((c) => c.clientId === id);
    if (update) return node(id, "sent", update.trainAccuracy);
    return node(id, shown.aggregatedAt !== null ? "sent" : "training");
  });
  const server: ServerState = open ? "collecting" : stage === "done" || stage === "checking" || stage === "testing" ? "final" : "averaged";
  return { round: shown.round, server, nodes, valAccuracy };
}
