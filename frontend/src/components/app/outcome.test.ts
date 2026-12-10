import { describe, expect, it } from "vitest";

import { compareModels, describeCost, formatSeconds, points, readOutcome } from "./outcome";

// Test fixture shaped like the backend's jobs/unlearn.py::_summary output.
const SUMMARY = {
  outcome: "promoted",
  promoted_version: 2,
  attempts: [
    {
      attempt: 1,
      strategy: "fed_erase",
      version: 1,
      passed: false,
      failed_checks: ["utility", "forgetting"],
      metrics: { test_accuracy: 0.71, utility_drop: 0.05, target_accuracy: 0.8, forgetting_gap: 0.12, distance_to_reference: 3.2 },
      distance_ratio: 0.75,
      cost: { wall_seconds: 12.34, rounds: 2, bytes_communicated: 1_800_000, storage_bytes: 0 },
    },
    {
      attempt: 2,
      strategy: "rollback",
      version: 2,
      passed: true,
      failed_checks: [],
      metrics: { test_accuracy: 0.76, utility_drop: 0, target_accuracy: 0.68, forgetting_gap: 0 },
      distance_ratio: 0,
      cost: { wall_seconds: 0.5, rounds: 1, bytes_communicated: 0, storage_bytes: 0 },
    },
  ],
  original: { test_accuracy: 0.77, target_accuracy: 0.9 },
  reference: { test_accuracy: 0.76, target_accuracy: 0.68 },
  total_cost: { wall_seconds: 12.84, rounds: 3, bytes_communicated: 1_800_000, storage_bytes: 0 },
  not_proven: "Approximate unlearning: measured, not proven.",
};

describe("readOutcome", () => {
  it("reads every measured field the backend writes", () => {
    const view = readOutcome(SUMMARY);
    expect(view.outcome).toBe("promoted");
    expect(view.promotedVersion).toBe(2);
    expect(view.attempts).toHaveLength(2);
    expect(view.attempts[0]).toMatchObject({
      strategy: "fed_erase",
      passed: false,
      failedChecks: ["utility", "forgetting"],
      testAccuracy: 0.71,
      utilityDrop: 0.05,
      targetAccuracy: 0.8,
      forgettingGap: 0.12,
      distanceRatio: 0.75,
    });
    expect(view.reference).toEqual({ testAccuracy: 0.76, targetAccuracy: 0.68 });
    expect(view.totalCost?.rounds).toBe(3);
    expect(view.notProven).toContain("not proven");
  });

  it("turns malformed or missing fields into nulls, never invented values", () => {
    const view = readOutcome({ outcome: "not_promoted", attempts: [null, { metrics: "x", passed: "yes" }], original: [] });
    expect(view.outcome).toBe("not promoted");
    expect(view.promotedVersion).toBeNull();
    expect(view.attempts).toHaveLength(1);
    expect(view.attempts[0]).toMatchObject({ strategy: "unknown", passed: false, testAccuracy: null, cost: null, failedChecks: [] });
    expect(view.original).toBeNull();
    expect(view.totalCost).toBeNull();
    expect(view.notProven).toBeNull();
  });
});

describe("formatting", () => {
  it("formats accuracy differences as signed percentage points", () => {
    expect(points(0.0123)).toBe("+1.2 pts");
    expect(points(-0.05)).toBe("−5.0 pts");
    expect(points(0)).toBe("±0.0 pts");
    expect(points(null)).toBe("—");
  });

  it("lists only the measured cost parts", () => {
    expect(describeCost({ wallSeconds: 12.34, rounds: 1, bytesCommunicated: 2_500_000, storageBytes: null })).toBe("12.3 s · 1 round · 2.5 MB");
    expect(describeCost({ wallSeconds: null, rounds: 3, bytesCommunicated: null, storageBytes: null })).toBe("3 rounds");
    expect(describeCost(null)).toBe("—");
  });
});

describe("compareModels", () => {
  const training = { wallSeconds: 300, rounds: 10, bytesCommunicated: 9_000_000, storageBytes: 40_000_000 };

  it("puts original, promoted unlearned and retrained side by side in a fixed order", () => {
    const models = compareModels(readOutcome(SUMMARY), training);
    expect(models.map((m) => m.kind)).toEqual(["original", "unlearned", "retrained"]);
    const [original, unlearned, retrained] = models;
    expect(original).toMatchObject({ label: "Original v0", testAccuracy: 0.77, targetAccuracy: 0.9, distanceRatio: 1, cost: training });
    // The promoted attempt (v2, rollback), not the failed first attempt.
    expect(unlearned).toMatchObject({ label: "Unlearned v2", testAccuracy: 0.76, targetAccuracy: 0.68, distanceRatio: 0 });
    expect(unlearned!.cost?.wallSeconds).toBe(12.84);
    expect(retrained).toMatchObject({ label: "Retrained", testAccuracy: 0.76, targetAccuracy: 0.68, distanceRatio: 0 });
  });

  it("leaves the unlearned model unmeasured when nothing was promoted", () => {
    const failed = readOutcome({ ...SUMMARY, outcome: "failed", promoted_version: null, attempts: [SUMMARY.attempts[0]] });
    const unlearned = compareModels(failed, null)[1]!;
    expect(unlearned).toMatchObject({ label: "Unlearned", testAccuracy: null, targetAccuracy: null, distanceRatio: null });
    expect(compareModels(failed, null)[0]!.cost).toBeNull();
  });
});

describe("formatSeconds", () => {
  it("formats short and long durations", () => {
    expect(formatSeconds(42.06)).toBe("42.1 s");
    expect(formatSeconds(125)).toBe("2m 5s");
    expect(formatSeconds(null)).toBe("—");
  });
});
