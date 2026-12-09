/**
 * Pure selectors over the Theater state: the phase list (stepper), the current
 * phase, and the scene model (which cube belongs to whom and what it shows).
 * Nothing here invents progress: every value is computed from applied entries.
 */
import type { Attempt, TheaterState } from "@/lib/theater/reducer";
import type { Snapshot } from "@/lib/theater/timeline";

export type PhaseKey =
  | "federation"
  | "request"
  | "reference"
  | "policy"
  | "influence"
  | "subtract"
  | "repair"
  | "rollback"
  | "verify"
  | "escalation"
  | "result";

/** Which phase an entry type belongs to (null: not a phase of its own). */
export function phaseOf(type: string | null | undefined): PhaseKey {
  if (!type) return "federation";
  if (type.startsWith("workflow.") || type === "job.queued" || type === "job.started") return "request";
  if (type.startsWith("reference.") || type === "verify.baseline") return "reference";
  switch (type) {
    case "policy.decided":
      return "policy";
    case "unlearn.influence_loaded":
      return "influence";
    case "unlearn.step":
      return "subtract";
    case "repair.round":
      return "repair";
    case "rollback.round":
      return "rollback";
    case "model.version_created":
    case "verify.metrics":
      return "verify";
    case "escalation.triggered":
      return "escalation";
    case "job.succeeded":
    case "job.failed":
      return "result";
    default:
      return "federation";
  }
}

export const currentPhase = (state: TheaterState): PhaseKey => phaseOf(state.last?.type);

// ---------------------------------------------------------------- influence

/**
 * Share of the target's accumulated update subtracted so far: sum over the
 * layer groups already calibrated of scale * ||D_l||^2 / ||D||^2. Null when the
 * job did not record per-layer norms (older runs): then nothing dissolves.
 */
export function subtractedFraction(attempt: Attempt): number | null {
  if (!attempt.influence) return 0; // nothing loaded, nothing subtracted yet
  const groups = attempt.influence.layerGroups;
  const energy = new Map(groups.map((g) => [g.name, g.l2Norm * g.l2Norm]));
  const total = [...energy.values()].reduce((a, b) => a + b, 0);
  if (!groups.length || total <= 0) return null;
  const removed = attempt.steps.reduce((sum, step) => sum + step.scale * (energy.get(step.layer) ?? 0), 0);
  return Math.min(1, Math.max(0, removed / total));
}

/** Share of the target's influence absent from attempt `index`'s candidate (null: unknown). */
export function candidateRemoval(attempts: readonly Attempt[], index: number): number | null {
  const attempt = attempts[index];
  if (!attempt) return 0;
  switch (attempt.strategy) {
    case "fed_erase":
      return subtractedFraction(attempt);
    case "extra_repair":
      return index > 0 ? candidateRemoval(attempts, index - 1) : null;
    case "rollback":
    case "retrain":
      // Rebuilt without the hospital: its influence is absent once the version exists.
      return attempt.version ? 1 : 0;
    default:
      return null;
  }
}

export interface ShownModel {
  /** Removed share of the target's cubes in the model shown (null: not measurable). */
  removal: number | null;
  caption: string;
  kind: "original" | "candidate" | "rejected" | "promoted" | "kept";
}

/** What the central grid shows right now. */
export function shownModel(state: TheaterState): ShownModel {
  const { attempts, finished } = state;
  if (finished) {
    const promoted = attempts.find((a) => a.version && a.version.version === finished.promotedVersion);
    if (finished.status === "succeeded" && promoted) {
      return {
        removal: candidateRemoval(attempts, attempts.indexOf(promoted)),
        caption: `Promoted v${promoted.version?.version} (${promoted.strategy})`,
        kind: "promoted",
      };
    }
    return { removal: 0, caption: "Nothing promoted: the original model stays active", kind: "kept" };
  }
  const last = attempts.at(-1);
  if (!last) return { removal: 0, caption: "Original model (v0)", kind: "original" };
  const removal = candidateRemoval(attempts, attempts.length - 1);
  if (last.verification && !last.verification.passed) {
    return { removal, caption: `Candidate v${last.version?.version ?? "?"} rejected by verification`, kind: "rejected" };
  }
  if (last.strategy === "rollback" || last.strategy === "retrain") {
    return last.version
      ? { removal, caption: `Candidate v${last.version.version} (${last.strategy})`, kind: "candidate" }
      : { removal: 0, caption: `Original model (v0); ${last.strategy} in progress`, kind: "original" };
  }
  return { removal, caption: `Candidate (${last.strategy}, attempt ${last.index})`, kind: "candidate" };
}

// ------------------------------------------------------------------ layout

export const GRID_SIDE = 10;
export const CELLS = GRID_SIDE * GRID_SIDE;

/** Largest-remainder rounding of `shares` to integers summing to `total` (or 0 if no share). */
export function allocate(shares: readonly number[], total: number): number[] {
  const sum = shares.reduce((a, b) => a + Math.max(0, b), 0);
  if (sum <= 0) return shares.map(() => 0);
  const exact = shares.map((s) => (Math.max(0, s) / sum) * total);
  const counts = exact.map(Math.floor);
  const order = exact.map((value, i) => ({ i, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  const missing = total - counts.reduce((a, b) => a + b, 0);
  for (let k = 0; k < missing; k += 1) {
    const i = order[k % order.length]?.i ?? 0;
    counts[i] = (counts[i] ?? 0) + 1;
  }
  return counts;
}

/** Deterministic permutation of 0..n-1 from a string seed (FNV-1a + mulberry32). */
export function permutation(n: number, seed: string): number[] {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  let s = h >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    const swap = out[i] ?? i;
    out[i] = out[j] ?? j;
    out[j] = swap;
  }
  return out;
}

export interface Cell {
  /** Position in the 10x10 grid. */
  index: number;
  /** Index into `participants`. */
  owner: number;
  target: boolean;
  /** For the target's cubes: the training round whose recorded update they stand for. */
  round: number | null;
  /** Order in which the target's cubes dissolve (0 first); -1 for others. */
  removalOrder: number;
}

export interface Layout {
  participants: (Snapshot["participants"][number] & { cells: number })[];
  cells: Cell[];
  targetCells: number;
}

/** Cubes proportional to measured influence shares; the target's split by recorded round. */
export function layoutOf(snapshot: Snapshot): Layout {
  const participants = snapshot.participants;
  const counts = allocate(
    participants.map((p) => p.influence_share),
    CELLS,
  );
  const positions = permutation(CELLS, snapshot.training?.job_id ?? snapshot.job.id);
  const targetIndex = participants.findIndex((p) => p.is_target);
  const rounds = snapshot.target_rounds;
  const targetCount = targetIndex >= 0 ? (counts[targetIndex] ?? 0) : 0;
  const perRound = allocate(
    rounds.map((r) => r.weighted_delta_l2_norm),
    targetCount,
  );
  const roundOf: number[] = perRound.flatMap((count, i) => Array.from({ length: count }, () => rounds[i]?.round ?? 0));
  const cells: Cell[] = [];
  let cursor = 0;
  let targetSeen = 0;
  counts.forEach((count, owner) => {
    for (let k = 0; k < count; k += 1) {
      const target = owner === targetIndex;
      cells.push({
        index: positions[cursor] ?? cursor,
        owner,
        target,
        round: target ? (roundOf[targetSeen] ?? null) : null,
        removalOrder: target ? targetSeen : -1,
      });
      if (target) targetSeen += 1;
      cursor += 1;
    }
  });
  return { participants: participants.map((p, i) => ({ ...p, cells: counts[i] ?? 0 })), cells, targetCells: targetCount };
}

/** How many of the target's cubes are dissolved for a removal share. */
export const dissolvedCount = (layout: Layout, removal: number | null): number =>
  removal === null ? 0 : Math.round(removal * layout.targetCells);

// ------------------------------------------------------------------- phases

export interface PhaseItem {
  id: string;
  key: PhaseKey;
  attempt: number | null;
  title: string;
  detail: string;
  at: string | null;
  seq: number | null;
  tone: "done" | "failed" | "passed" | "info";
}

const pct = (v: number | null | undefined) => (typeof v === "number" ? `${(v * 100).toFixed(1)}%` : "—");

/** Every phase that has a record or event, in order (nothing for steps that did not happen). */
export function phaseItems(state: TheaterState): PhaseItem[] {
  const items: PhaseItem[] = [];
  const wf = state.workflow;
  if (wf.created) items.push({ id: "created", key: "request", attempt: null, title: "Deletion requested", detail: wf.created.by ? `by ${wf.created.by.email}` : "", at: wf.created.ts, seq: null, tone: "done" });
  if (wf.submitted)
    items.push({
      id: "submitted",
      key: "request",
      attempt: null,
      title: "Submitted after an identity re-check",
      detail: wf.submitStepUp ? `step-up verified ${new Date(wf.submitStepUp.ts).toLocaleTimeString()}` : "no step-up record found in the audit log",
      at: wf.submitted.ts,
      seq: null,
      tone: wf.submitStepUp ? "done" : "info",
    });
  if (wf.approved)
    items.push({
      id: "approved",
      key: "request",
      attempt: null,
      title: "Approved by a second admin",
      detail: `${wf.approved.by ? `by ${wf.approved.by.email}` : ""}${wf.decideStepUp ? ` · step-up verified ${new Date(wf.decideStepUp.ts).toLocaleTimeString()}` : ""}`,
      at: wf.approved.ts,
      seq: null,
      tone: "done",
    });
  if (state.started) items.push({ id: "started", key: "request", attempt: null, title: "Unlearning job started", detail: "", at: state.started.ts, seq: state.started.seq, tone: "done" });
  const ref = state.reference;
  if (ref.rounds.length || ref.ready || state.baseline) {
    const lastRound = ref.rounds.at(-1);
    items.push({
      id: "reference",
      key: "reference",
      attempt: null,
      title: "Reference retrained without the hospital",
      detail: state.baseline
        ? `measured: reference test ${pct(state.baseline.reference.testAccuracy)}, original test ${pct(state.baseline.original.testAccuracy)}`
        : ref.ready
          ? "ready"
          : `round ${lastRound?.round ?? "?"} of ${lastRound?.lastRound ?? "?"}`,
      at: (state.baseline ?? ref.ready ?? lastRound)?.ts ?? null,
      seq: (state.baseline ?? ref.ready ?? lastRound)?.seq ?? null,
      tone: "done",
    });
  }
  state.attempts.forEach((a, i) => {
    const n = a.index;
    items.push({ id: `policy-${n}`, key: "policy", attempt: n, title: `Policy chose ${a.strategy}`, detail: a.reasonCodes.join(", "), at: a.decided.ts, seq: a.decided.seq, tone: "done" });
    if (a.influence)
      items.push({
        id: `influence-${n}`,
        key: "influence",
        attempt: n,
        title: "Stored influence loaded",
        detail: `${a.influence.records ?? "?"} recorded updates, rounds ${a.influence.rounds.join(", ")}`,
        at: a.influence.ts,
        seq: a.influence.seq,
        tone: "done",
      });
    if (a.steps.length) {
      const last = a.steps.at(-1);
      const removed = subtractedFraction(a);
      items.push({
        id: `subtract-${n}`,
        key: "subtract",
        attempt: n,
        title: `Calibrated subtraction: ${a.steps.length} layer group${a.steps.length === 1 ? "" : "s"}`,
        detail: `${removed === null ? "" : `${pct(removed)} of the update energy subtracted · `}distance ratio ${last?.distanceRatio?.toFixed(3) ?? "—"}`,
        at: last?.ts ?? null,
        seq: last?.seq ?? null,
        tone: "done",
      });
    }
    if (a.repairs.length) {
      const last = a.repairs.at(-1);
      items.push({
        id: `repair-${n}`,
        key: "repair",
        attempt: n,
        title: `Repair: ${a.repairs.length} round${a.repairs.length === 1 ? "" : "s"} by the remaining hospitals`,
        detail: `validation ${pct(last?.valAccuracy)}${last?.recoveryTarget ? ` (target ${pct(last.recoveryTarget)})` : ""}`,
        at: last?.ts ?? null,
        seq: last?.seq ?? null,
        tone: "done",
      });
    }
    if (a.rollbacks.length) {
      const last = a.rollbacks.at(-1);
      items.push({
        id: `rollback-${n}`,
        key: "rollback",
        attempt: n,
        title: `Rollback: retraining rounds ${a.rollbacks[0]?.round ?? "?"}–${last?.round ?? "?"} without the hospital`,
        detail: `round ${last?.round} of ${last?.lastRound ?? "?"}`,
        at: last?.ts ?? null,
        seq: last?.seq ?? null,
        tone: "done",
      });
    }
    if (a.version)
      items.push({ id: `version-${n}`, key: "verify", attempt: n, title: `Candidate v${a.version.version} saved`, detail: a.version.stateSha256 ? `sha256 ${a.version.stateSha256.slice(0, 12)}…` : "", at: a.version.ts, seq: a.version.seq, tone: "done" });
    if (a.verification)
      items.push({
        id: `verify-${n}`,
        key: "verify",
        attempt: n,
        title: a.verification.passed ? "Verification passed" : "Verification failed",
        detail: a.verification.passed ? "all checks within thresholds" : `failed: ${a.verification.failed.join(", ")}`,
        at: a.verification.ts,
        seq: a.verification.seq,
        tone: a.verification.passed ? "passed" : "failed",
      });
    const escalation = state.escalations[i];
    if (escalation)
      items.push({
        id: `escalation-${n}`,
        key: "escalation",
        attempt: n,
        title: escalation.to ? `Escalated: ${escalation.from} → ${escalation.to}` : "Ladder exhausted",
        detail: escalation.reasonCodes.join(", "),
        at: escalation.ts,
        seq: escalation.seq,
        tone: "info",
      });
  });
  if (state.finished)
    items.push({
      id: "result",
      key: "result",
      attempt: null,
      title: state.finished.status === "failed" ? "Job failed" : state.finished.promotedVersion !== null ? `Promoted v${state.finished.promotedVersion}` : "Finished: nothing promoted",
      detail: state.finished.error ?? state.finished.outcome?.replace(/_/g, " ") ?? "",
      at: state.finished.ts,
      seq: state.finished.seq,
      tone: state.finished.status === "failed" ? "failed" : state.finished.promotedVersion !== null ? "passed" : "info",
    });
  return items;
}

/** The strategy ladder as far as this run has walked it (attempted rungs in order). */
export function ladderOf(state: TheaterState): { strategy: string; status: "passed" | "failed" | "running" }[] {
  return state.attempts.map((a) => ({
    strategy: a.strategy,
    status: a.verification ? (a.verification.passed ? "passed" : "failed") : "running",
  }));
}

// -------------------------------------------------------------------- scene

export interface SceneInputs {
  /** Target cubes with removalOrder below this are detached and dissolved. */
  dissolved: number;
  /** The target's stored influence is loaded for the running attempt (its cubes light up). */
  lit: boolean;
  /** One-shot pulse of some hospitals, keyed by the entry that caused it. */
  pulse: { key: string; owners: number[]; flow: boolean } | null;
  /** One-shot verification sweep, keyed by its event. */
  scan: { key: string; passed: boolean } | null;
  model: ShownModel;
}

/**
 * Everything the 3D scene shows, as a pure function of the reducer state and the
 * layout. The scene only animates transitions between these values.
 */
export function sceneOf(state: TheaterState, layout: Layout): SceneInputs {
  const model = shownModel(state);
  const target = layout.participants.findIndex((p) => p.is_target);
  const others = layout.participants.map((_, i) => i).filter((i) => i !== target);
  const last = state.last;
  const attempt = state.attempts.at(-1);
  let pulse: SceneInputs["pulse"] = null;
  if (last) {
    if (last.type.startsWith("workflow.") && target >= 0) pulse = { key: last.key, owners: [target], flow: false };
    else if (last.type === "reference.round") pulse = { key: last.key, owners: others, flow: false };
    else if (last.type === "repair.round" || last.type === "rollback.round") pulse = { key: last.key, owners: others, flow: true };
  }
  const scan =
    last?.type === "verify.metrics" && attempt?.verification ? { key: last.key, passed: attempt.verification.passed } : null;
  return {
    dissolved: dissolvedCount(layout, model.removal),
    lit: !state.finished && attempt?.influence !== null && attempt?.influence !== undefined,
    pulse,
    scan,
    model,
  };
}

/** "Hospital C (simulated PathMNIST partition)" -> "Hospital C" for tight spots; panels keep the full name. */
export const shortLabel = (label: string): string => label.replace(/\s*\(.*\)\s*$/, "") || label;
