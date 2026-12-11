/**
 * Test fixture (tests only): a Theater snapshot and event sequence shaped like a
 * real platform unlearn job. Values follow the acceptance run of Prompt 5
 * (FedErase failed verification on utility, forgetting and distance; rollback
 * passed and was promoted), with the Prompt 6 fields added.
 */
import type { JobEvent, Snapshot } from "@/lib/theater/timeline";

const JOB = "3b0c3f4e-0000-4000-8000-000000000001";
const TRAINING = "3b0c3f4e-0000-4000-8000-000000000002";
const REQUEST = "3b0c3f4e-0000-4000-8000-000000000003";
const t = (seconds: number) => new Date(Date.UTC(2026, 11, 9, 17, 30, 0) + seconds * 1000).toISOString();

export const snapshot: Snapshot = {
  job: {
    id: JOB,
    type: "unlearn",
    status: "succeeded",
    hospital_id: "h-c",
    training_job_id: TRAINING,
    params: {},
    result: null,
    error: null,
    run_id: "run-unlearn",
    created_at: t(0),
    started_at: t(1),
    finished_at: t(340),
  },
  training: { job_id: TRAINING, run_id: "run-train", rounds: 8, test_accuracy: 0.768, finished_at: t(-1200) },
  workflow: {
    request_id: REQUEST,
    status: "completed",
    reason: "Withdraw our partition",
    created_at: t(-300),
    submitted_at: t(-200),
    decided_at: t(-10),
    completed_at: t(340),
    decision_note: null,
    requested_by: { email: "admin-c@test.invalid", role: "hospital_admin" },
    decided_by: { email: "root@test.invalid", role: "platform_admin" },
    submit_step_up_at: t(-210),
    decide_step_up_at: t(-20),
    latest_job_id: JOB,
    can_retry: false,
  },
  influence_measure: "share of summed weighted update norms",
  participants: [
    { key: "hospital_a", label: "Hospital A", is_target: false, is_viewer: false, pseudonymous: false, influence_share: 0.35, weighted_norm_sum: 3.5, updates: 8, first_round: 1 },
    { key: "hospital_b", label: "Hospital B", is_target: false, is_viewer: false, pseudonymous: false, influence_share: 0.33, weighted_norm_sum: 3.3, updates: 8, first_round: 1 },
    { key: "hospital_c", label: "Hospital C", is_target: true, is_viewer: false, pseudonymous: false, influence_share: 0.32, weighted_norm_sum: 3.2, updates: 6, first_round: 3 },
  ],
  target_rounds: [
    [3, 0.8],
    [4, 0.6],
    [5, 0.5],
    [6, 0.5],
    [7, 0.4],
    [8, 0.4],
  ].map(([round = 0, norm = 0]) => ({
    round,
    weighted_delta_l2_norm: norm,
    num_samples: 3000,
    delta_size_bytes: 151_000,
    erased_at: null,
  })),
  versions: [],
  audit: [],
  report_available: true,
};

let seq = 0;
const e = (seconds: number, type: string, payload: Record<string, unknown> = {}): JobEvent => {
  seq += 1;
  return { id: seq, job_id: JOB, type, ts: t(seconds), payload };
};

const checks = (passed: boolean) => [
  { name: "utility", rule: "acc(reference) - acc(candidate) <= threshold", value: passed ? 0 : 0.0316, passed, threshold: 0.02 },
  { name: "forgetting", rule: "|target_acc(candidate) - target_acc(reference)| <= threshold", value: passed ? 0 : -0.115, passed, threshold: 0.05 },
  { name: "distance", rule: "||candidate - reference|| / ||original - reference|| <= threshold", value: passed ? 0 : 0.752, passed, threshold: 0.5 },
];

export const events: JobEvent[] = [
  e(0, "job.queued", { type: "unlearn" }),
  e(1, "job.started", { type: "unlearn" }),
  e(20, "reference.round", { round: 1, last_round: 8, clients: ["hospital_a", "hospital_b"] }),
  e(40, "reference.round", { round: 2, last_round: 8, clients: ["hospital_a", "hospital_b"] }),
  e(150, "reference.ready", { method: "retrain", clients: ["hospital_a", "hospital_b"], cost: { wall_seconds: 140, rounds: 8, bytes_communicated: 4_000_000, storage_bytes: 300_000 } }),
  e(151, "verify.baseline", {
    original: { test_accuracy: 0.768, test_loss: 0.66, target_accuracy: 0.81, canary_success: 0.079 },
    reference: { test_accuracy: 0.744, test_loss: 0.72, target_accuracy: 0.627, canary_success: 0.0002 },
    original_distance: 2.1,
    thresholds: { max_utility_drop: 0.02, max_forgetting_gap: 0.05, max_canary_gap: 0.05, max_distance_ratio: 0.5 },
  }),
  e(152, "policy.decided", {
    attempt: 1,
    strategy: "fed_erase",
    compress: true,
    repair_rounds: 3,
    reason_codes: ["FIRST_RUNG_FED_ERASE", "URGENCY_NORMAL", "LOW_BANDWIDTH_COMPRESS"],
    conditions: { battery: null, clients: ["hospital_a", "hospital_b"], compute: 0.6, memory_gb: 8, latency_ms: 60, reliability: 0.98, bandwidth_mbps: 15 },
  }),
  e(153, "unlearn.influence_loaded", {
    target: "hospital_c",
    records: 6,
    rounds: [3, 4, 5, 6, 7, 8],
    storage_bytes: 909_647,
    accumulated_delta_l2_norm: 1.65,
    layer_groups: [
      { name: "head", l2_norm: 3 },
      { name: "features.4", l2_norm: 4 },
    ],
  }),
  e(160, "unlearn.step", { layer: "head", scale: 1, evaluations: 1, val_accuracy: 0.753, val_accuracy_floor: 0.718, distance_ratio: 0.93 }),
  e(170, "unlearn.step", { layer: "features.4", scale: 0.5, evaluations: 3, val_accuracy: 0.632, val_accuracy_floor: 0.718, distance_ratio: 0.81 }),
  e(190, "repair.round", { round: 1, strategy: "fed_erase", compressed: true, max_rounds: 3, val_accuracy: 0.784, recovery_target: 0.718, distance_ratio: 0.752 }),
  e(191, "model.version_created", { version: 1, parent: 0, strategy: "fed_erase", status: "candidate", state_sha256: "48d86c78de38902a" }),
  e(198, "verify.metrics", {
    attempt: 1,
    version: 1,
    strategy: "fed_erase",
    passed: false,
    failed: ["utility", "forgetting", "distance"],
    checks: checks(false),
    metrics: { test_accuracy: 0.7125, target_accuracy: 0.512 },
    distance_ratio: 0.752,
  }),
  e(199, "escalation.triggered", { from: "fed_erase", to: "rollback", failed_checks: ["utility", "forgetting", "distance"], reason_codes: ["FAILED_DISTANCE", "ESCALATE_ROLLBACK"] }),
  e(200, "policy.decided", { attempt: 2, strategy: "rollback", compress: false, repair_rounds: 0, reason_codes: ["ESCALATE_ROLLBACK"], conditions: null }),
  e(230, "rollback.round", { round: 3, last_round: 8, rollback_round: 2, clients: ["hospital_a", "hospital_b"] }),
  e(260, "rollback.round", { round: 4, last_round: 8, rollback_round: 2, clients: ["hospital_a", "hospital_b"] }),
  e(330, "model.version_created", { version: 2, parent: 0, strategy: "rollback", status: "candidate", state_sha256: "89b6106fbe8b4ee3" }),
  e(337, "verify.metrics", {
    attempt: 2,
    version: 2,
    strategy: "rollback",
    passed: true,
    failed: [],
    checks: checks(true),
    metrics: { test_accuracy: 0.744, target_accuracy: 0.627 },
    distance_ratio: 0,
  }),
  e(340, "job.succeeded", { result: { run_id: "run-unlearn", outcome: "promoted", promoted_version: 2 } }),
];
