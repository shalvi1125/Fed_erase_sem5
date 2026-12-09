/**
 * Event sequence -> Theater state. Pure and deterministic: the same timeline
 * prefix always gives the same state (live and replay share this code), and a
 * step that has no record or event never appears. Unknown event types are
 * counted, never guessed at.
 */
import type { TimelineEntry } from "@/lib/theater/timeline";

type Payload = Record<string, unknown>;

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const bool = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
const rec = (value: unknown): Payload | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Payload) : null);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const numbers = (value: unknown): number[] => (Array.isArray(value) ? value.filter((v): v is number => typeof v === "number") : []);

export interface Stamp {
  ts: string;
  seq: number | null;
}

export interface Actor {
  email: string;
  role: string;
}

export interface Evaluation {
  testAccuracy: number | null;
  targetAccuracy: number | null;
  canarySuccess: number | null;
}

export interface Cost {
  wallSeconds: number | null;
  rounds: number | null;
  bytesCommunicated: number | null;
  storageBytes: number | null;
}

export interface Conditions {
  compute: number | null;
  memoryGb: number | null;
  latencyMs: number | null;
  reliability: number | null;
  bandwidthMbps: number | null;
  battery: number | null;
  clients: number;
}

export interface LayerGroup {
  name: string;
  l2Norm: number;
}

export interface Influence extends Stamp {
  records: number | null;
  rounds: number[];
  storageBytes: number | null;
  accumulatedNorm: number | null;
  layerGroups: LayerGroup[];
}

export interface Step extends Stamp {
  layer: string;
  scale: number;
  valAccuracy: number | null;
  evaluations: number | null;
  floor: number | null;
  distanceRatio: number | null;
}

export interface TrainingRound extends Stamp {
  round: number;
  lastRound: number | null;
  valAccuracy: number | null;
  recoveryTarget: number | null;
  distanceRatio: number | null;
  clients: number;
}

export interface Check {
  name: string;
  value: number | null;
  threshold: number | null;
  passed: boolean;
  rule: string;
}

export interface Verification extends Stamp {
  passed: boolean;
  failed: string[];
  checks: Check[];
  distanceRatio: number | null;
  testAccuracy: number | null;
  targetAccuracy: number | null;
}

export interface Attempt {
  index: number;
  strategy: string;
  decided: Stamp;
  repairRounds: number | null;
  compress: boolean | null;
  reasonCodes: string[];
  conditions: Conditions | null;
  influence: Influence | null;
  steps: Step[];
  repairs: TrainingRound[];
  rollbacks: TrainingRound[];
  version: (Stamp & { version: number; parent: number | null; stateSha256: string | null }) | null;
  verification: Verification | null;
}

export interface Escalation extends Stamp {
  from: string | null;
  to: string | null;
  failedChecks: string[];
  reasonCodes: string[];
}

export interface TheaterState {
  /** Entries applied so far (the playhead). */
  applied: number;
  lastSeq: number;
  workflow: {
    created: (Stamp & { reason: string | null; by: Actor | null }) | null;
    submitStepUp: Stamp | null;
    submitted: (Stamp & { by: Actor | null }) | null;
    decideStepUp: Stamp | null;
    approved: (Stamp & { by: Actor | null; note: string | null }) | null;
  };
  queued: Stamp | null;
  started: Stamp | null;
  reference: { rounds: TrainingRound[]; ready: (Stamp & { cost: Cost; clients: number }) | null };
  baseline:
    | (Stamp & {
        original: Evaluation;
        reference: Evaluation;
        originalDistance: number | null;
        thresholds: Record<string, number>;
      })
    | null;
  attempts: Attempt[];
  escalations: Escalation[];
  finished: (Stamp & { status: "succeeded" | "failed"; outcome: string | null; promotedVersion: number | null; error: string | null }) | null;
  /** Event types this client does not know (shown as a count, never animated). */
  unknown: number;
  /** The last entry applied: drives the "current phase" and one-shot effects. */
  last: { key: string; type: string; seq: number | null } | null;
}

export const initialState: TheaterState = {
  applied: 0,
  lastSeq: 0,
  workflow: { created: null, submitStepUp: null, submitted: null, decideStepUp: null, approved: null },
  queued: null,
  started: null,
  reference: { rounds: [], ready: null },
  baseline: null,
  attempts: [],
  escalations: [],
  finished: null,
  unknown: 0,
  last: null,
};

function actor(value: unknown): Actor | null {
  const r = rec(value);
  const email = str(r?.email);
  const role = str(r?.role);
  return email && role ? { email, role } : null;
}

function evaluation(value: unknown): Evaluation {
  const r = rec(value);
  return { testAccuracy: num(r?.test_accuracy), targetAccuracy: num(r?.target_accuracy), canarySuccess: num(r?.canary_success) };
}

export function cost(value: unknown): Cost {
  const r = rec(value);
  return {
    wallSeconds: num(r?.wall_seconds),
    rounds: num(r?.rounds),
    bytesCommunicated: num(r?.bytes_communicated),
    storageBytes: num(r?.storage_bytes),
  };
}

function conditions(value: unknown): Conditions | null {
  const r = rec(value);
  if (!r) return null;
  return {
    compute: num(r.compute),
    memoryGb: num(r.memory_gb),
    latencyMs: num(r.latency_ms),
    reliability: num(r.reliability),
    bandwidthMbps: num(r.bandwidth_mbps),
    battery: num(r.battery),
    clients: strings(r.clients).length,
  };
}

function round(stamp: Stamp, p: Payload): TrainingRound | null {
  const index = num(p.round);
  if (index === null) return null;
  return {
    ...stamp,
    round: index,
    lastRound: num(p.last_round) ?? num(p.max_rounds),
    valAccuracy: num(p.val_accuracy),
    recoveryTarget: num(p.recovery_target),
    distanceRatio: num(p.distance_ratio),
    clients: strings(p.clients).length,
  };
}

/** Replace the current (last) attempt; events for an attempt that never started are dropped. */
function withAttempt(state: TheaterState, update: (attempt: Attempt) => Attempt | null): TheaterState {
  const current = state.attempts.at(-1);
  if (!current) return { ...state, unknown: state.unknown + 1 };
  const next = update(current);
  if (!next) return state;
  return { ...state, attempts: [...state.attempts.slice(0, -1), next] };
}

function applyEntry(state: TheaterState, entry: TimelineEntry): TheaterState {
  const p = entry.payload;
  const stamp: Stamp = { ts: entry.ts, seq: entry.seq };
  switch (entry.type) {
    case "workflow.created":
      return { ...state, workflow: { ...state.workflow, created: { ...stamp, reason: str(p.reason), by: actor(p.by) } } };
    case "workflow.submit_step_up":
      return { ...state, workflow: { ...state.workflow, submitStepUp: stamp } };
    case "workflow.submitted":
      return { ...state, workflow: { ...state.workflow, submitted: { ...stamp, by: actor(p.by) } } };
    case "workflow.decide_step_up":
      return { ...state, workflow: { ...state.workflow, decideStepUp: stamp } };
    case "workflow.approved":
      return { ...state, workflow: { ...state.workflow, approved: { ...stamp, by: actor(p.by), note: str(p.note) } } };
    case "job.queued":
      return { ...state, queued: stamp };
    case "job.started":
      return { ...state, started: stamp };
    case "reference.round": {
      const r = round(stamp, p);
      return r ? { ...state, reference: { ...state.reference, rounds: [...state.reference.rounds, r] } } : state;
    }
    case "reference.ready":
      return { ...state, reference: { ...state.reference, ready: { ...stamp, cost: cost(p.cost), clients: strings(p.clients).length } } };
    case "verify.baseline": {
      const thresholds: Record<string, number> = {};
      for (const [key, value] of Object.entries(rec(p.thresholds) ?? {})) {
        const n = num(value);
        if (n !== null) thresholds[key] = n;
      }
      return {
        ...state,
        baseline: {
          ...stamp,
          original: evaluation(p.original),
          reference: evaluation(p.reference),
          originalDistance: num(p.original_distance),
          thresholds,
        },
      };
    }
    case "policy.decided": {
      const strategy = str(p.strategy);
      if (!strategy) return state;
      const attempt: Attempt = {
        index: num(p.attempt) ?? state.attempts.length + 1,
        strategy,
        decided: stamp,
        repairRounds: num(p.repair_rounds),
        compress: bool(p.compress),
        reasonCodes: strings(p.reason_codes),
        conditions: conditions(p.conditions),
        influence: null,
        steps: [],
        repairs: [],
        rollbacks: [],
        version: null,
        verification: null,
      };
      return { ...state, attempts: [...state.attempts, attempt] };
    }
    case "unlearn.influence_loaded":
      return withAttempt(state, (a) => ({
        ...a,
        influence: {
          ...stamp,
          records: num(p.records),
          rounds: numbers(p.rounds),
          storageBytes: num(p.storage_bytes),
          accumulatedNorm: num(p.accumulated_delta_l2_norm),
          layerGroups: (Array.isArray(p.layer_groups) ? p.layer_groups : [])
            .map((g) => {
              const r = rec(g);
              const name = str(r?.name);
              const l2Norm = num(r?.l2_norm);
              return name !== null && l2Norm !== null ? { name, l2Norm } : null;
            })
            .filter((g): g is LayerGroup => g !== null),
        },
      }));
    case "unlearn.step": {
      const layer = str(p.layer);
      const scale = num(p.scale);
      if (layer === null || scale === null) return state;
      return withAttempt(state, (a) => ({
        ...a,
        steps: [
          ...a.steps,
          {
            ...stamp,
            layer,
            scale,
            valAccuracy: num(p.val_accuracy),
            evaluations: num(p.evaluations),
            floor: num(p.val_accuracy_floor),
            distanceRatio: num(p.distance_ratio),
          },
        ],
      }));
    }
    case "repair.round": {
      const r = round(stamp, p);
      return r ? withAttempt(state, (a) => ({ ...a, repairs: [...a.repairs, r] })) : state;
    }
    case "rollback.round": {
      const r = round(stamp, p);
      return r ? withAttempt(state, (a) => ({ ...a, rollbacks: [...a.rollbacks, r] })) : state;
    }
    case "model.version_created": {
      const version = num(p.version);
      if (version === null) return state;
      return withAttempt(state, (a) => ({ ...a, version: { ...stamp, version, parent: num(p.parent), stateSha256: str(p.state_sha256) } }));
    }
    case "verify.metrics": {
      const metrics = rec(p.metrics);
      const checks = (Array.isArray(p.checks) ? p.checks : [])
        .map((c): Check | null => {
          const r = rec(c);
          const name = str(r?.name);
          const passed = bool(r?.passed);
          return name !== null && passed !== null
            ? { name, passed, value: num(r?.value), threshold: num(r?.threshold), rule: str(r?.rule) ?? "" }
            : null;
        })
        .filter((c): c is Check => c !== null);
      return withAttempt(state, (a) => ({
        ...a,
        verification: {
          ...stamp,
          passed: bool(p.passed) ?? false,
          failed: strings(p.failed),
          checks,
          distanceRatio: num(p.distance_ratio),
          testAccuracy: num(metrics?.test_accuracy),
          targetAccuracy: num(metrics?.target_accuracy),
        },
      }));
    }
    case "escalation.triggered":
      return {
        ...state,
        escalations: [
          ...state.escalations,
          { ...stamp, from: str(p.from), to: str(p.to), failedChecks: strings(p.failed_checks), reasonCodes: strings(p.reason_codes) },
        ],
      };
    case "job.succeeded":
    case "job.failed": {
      const result = rec(p.result);
      return {
        ...state,
        finished: {
          ...stamp,
          status: entry.type === "job.succeeded" ? "succeeded" : "failed",
          outcome: str(result?.outcome),
          promotedVersion: num(result?.promoted_version),
          error: str(p.error),
        },
      };
    }
    default:
      return { ...state, unknown: state.unknown + 1 };
  }
}

/** Apply one timeline entry. */
export function reduce(state: TheaterState, entry: TimelineEntry): TheaterState {
  const next = applyEntry(state, entry);
  return {
    ...next,
    applied: state.applied + 1,
    lastSeq: entry.seq ?? state.lastSeq,
    last: { key: entry.key, type: entry.type, seq: entry.seq },
  };
}

/** The state after the first `count` entries (count defaults to all). */
export function stateAt(timeline: readonly TimelineEntry[], count = timeline.length): TheaterState {
  return timeline.slice(0, Math.max(0, count)).reduce(reduce, initialState);
}
