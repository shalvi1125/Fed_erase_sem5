/**
 * Defensive reader for a deletion request's `result` (an open JSON object in the API
 * contract, written by the backend's unlearning job). Anything missing or malformed
 * becomes null rather than a made-up value.
 */

type Num = number | null;

export interface EvaluationView {
  testAccuracy: Num;
  targetAccuracy: Num;
}

export interface CostView {
  wallSeconds: Num;
  rounds: Num;
  bytesCommunicated: Num;
  storageBytes: Num;
}

export interface AttemptView {
  attempt: Num;
  strategy: string;
  version: Num;
  passed: boolean;
  failedChecks: string[];
  testAccuracy: Num;
  /** acc(reference) - acc(candidate); positive means the candidate is worse. */
  utilityDrop: Num;
  /** Accuracy on the forgotten hospital's data. */
  targetAccuracy: Num;
  /** target_acc(candidate) - target_acc(reference). */
  forgettingGap: Num;
  distanceRatio: Num;
  cost: CostView | null;
}

export interface OutcomeView {
  outcome: string;
  promotedVersion: Num;
  attempts: AttemptView[];
  original: EvaluationView | null;
  reference: EvaluationView | null;
  totalCost: CostView | null;
  /** Cost of the retrained reference (recorded from Prompt 6 on). */
  referenceCost: CostView | null;
  /** ||original - reference||: the scale of every distance ratio (Prompt 6 on). */
  originalDistance: Num;
  notProven: string | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function num(value: unknown): Num {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function evaluation(value: unknown): EvaluationView | null {
  const r = record(value);
  return r ? { testAccuracy: num(r.test_accuracy), targetAccuracy: num(r.target_accuracy) } : null;
}

export function cost(value: unknown): CostView | null {
  const r = record(value);
  return r
    ? { wallSeconds: num(r.wall_seconds), rounds: num(r.rounds), bytesCommunicated: num(r.bytes_communicated), storageBytes: num(r.storage_bytes) }
    : null;
}

function attempt(value: Record<string, unknown>): AttemptView {
  const metrics = record(value.metrics) ?? {};
  return {
    attempt: num(value.attempt),
    strategy: typeof value.strategy === "string" ? value.strategy : "unknown",
    version: num(value.version),
    passed: value.passed === true,
    failedChecks: Array.isArray(value.failed_checks) ? value.failed_checks.filter((c): c is string => typeof c === "string") : [],
    testAccuracy: num(metrics.test_accuracy),
    utilityDrop: num(metrics.utility_drop),
    targetAccuracy: num(metrics.target_accuracy),
    forgettingGap: num(metrics.forgetting_gap),
    distanceRatio: num(value.distance_ratio),
    cost: cost(value.cost),
  };
}

/** Parse the stored outcome summary into display-ready, null-safe fields. */
export function readOutcome(result: Record<string, unknown>): OutcomeView {
  const attempts = Array.isArray(result.attempts)
    ? result.attempts.map(record).filter((a): a is Record<string, unknown> => a !== null)
    : [];
  return {
    outcome: typeof result.outcome === "string" ? result.outcome.replace(/_/g, " ") : "unknown",
    promotedVersion: num(result.promoted_version),
    attempts: attempts.map(attempt),
    original: evaluation(result.original),
    reference: evaluation(result.reference),
    totalCost: cost(result.total_cost),
    referenceCost: cost(result.reference_cost),
    originalDistance: num(result.original_distance),
    notProven: typeof result.not_proven === "string" ? result.not_proven : null,
  };
}

/** A difference of two accuracies in percentage points, signed ("+1.2 pts"). */
export function points(delta: Num): string {
  if (delta === null) return "—";
  const value = Math.abs(delta * 100).toFixed(1);
  if (value === "0.0") return "±0.0 pts";
  return `${delta > 0 ? "+" : "−"}${value} pts`;
}

/** Bytes as "1.8 MB" / "910 KB" (decimal units). */
export function formatBytes(value: Num): string {
  if (value === null) return "—";
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)} MB`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(0)} KB`;
  return `${value} B`;
}

/** "12.4 s · 3 rounds · 1.8 MB": only the parts that were measured. */
export function describeCost(value: CostView | null): string {
  if (!value) return "—";
  const parts: string[] = [];
  if (value.wallSeconds !== null) parts.push(`${value.wallSeconds.toFixed(1)} s`);
  if (value.rounds !== null) parts.push(`${value.rounds} ${value.rounds === 1 ? "round" : "rounds"}`);
  if (value.bytesCommunicated !== null) parts.push(`${(value.bytesCommunicated / 1e6).toFixed(1)} MB`);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

export type ModelKind = "original" | "unlearned" | "retrained";

/** One model in the original / unlearned / retrained comparison. */
export interface ComparedModel {
  kind: ModelKind;
  label: string;
  testAccuracy: Num;
  /** Accuracy on the withdrawing hospital's data. */
  targetAccuracy: Num;
  /** ||model - reference|| / ||original - reference||: 1 and 0 by definition at the ends. */
  distanceRatio: Num;
  cost: CostView | null;
}

/**
 * The three models of one finished deletion, in a fixed order: the original (with
 * the training job's cost), the promoted unlearned version (with the cost of every
 * attempt of the ladder) and the retrained reference. Nothing promoted: the
 * unlearned model's measurements stay null.
 */
export function compareModels(outcome: OutcomeView, trainingCost: CostView | null): ComparedModel[] {
  const promoted = outcome.attempts.find((a) => a.passed && a.version === outcome.promotedVersion) ?? null;
  return [
    {
      kind: "original",
      label: "Original v0",
      testAccuracy: outcome.original?.testAccuracy ?? null,
      targetAccuracy: outcome.original?.targetAccuracy ?? null,
      distanceRatio: 1,
      cost: trainingCost,
    },
    {
      kind: "unlearned",
      label: promoted?.version != null ? `Unlearned v${promoted.version}` : "Unlearned",
      testAccuracy: promoted?.testAccuracy ?? null,
      targetAccuracy: promoted?.targetAccuracy ?? null,
      distanceRatio: promoted?.distanceRatio ?? null,
      cost: outcome.totalCost,
    },
    {
      kind: "retrained",
      label: "Retrained",
      testAccuracy: outcome.reference?.testAccuracy ?? null,
      targetAccuracy: outcome.reference?.targetAccuracy ?? null,
      distanceRatio: 0,
      cost: outcome.referenceCost,
    },
  ];
}

/** Seconds as "42.1 s" or "2m 5s". */
export function formatSeconds(value: Num | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value < 60) return `${value.toFixed(1)} s`;
  return `${Math.floor(value / 60)}m ${Math.round(value % 60)}s`;
}
