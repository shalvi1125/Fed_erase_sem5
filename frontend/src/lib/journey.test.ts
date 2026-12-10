import { describe, expect, it } from "vitest";

import { accessStatus } from "./access";
import { type DeletionLike, type JobLike, hospitalJourney, nextStep, platformJourney } from "./journey";
import { readTraining, totalRounds } from "./training";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const job = (id: string, type: string, status: string, created_at = "2026-12-10T10:00:00Z"): JobLike => ({ id, type, status, created_at });
const request = (status: string, unlearn_job_id: string | null = null, created_at = "2026-12-10T11:00:00Z"): DeletionLike => ({
  id: `r-${status}`,
  status,
  unlearn_job_id,
  created_at,
});
const empty = { jobs: [], hasActiveModel: false, derivedVersions: 0, invitations: [], deletions: [], now: NOW };
const states = (steps: { key: string; state: string }[]) => Object.fromEntries(steps.map((s) => [s.key, s.state]));

describe("platform admin journey", () => {
  it("starts with training on an empty platform", () => {
    const steps = platformJourney(empty);
    expect(nextStep(steps)).toMatchObject({ key: "train", state: "todo", action: { href: "/app/jobs" } });
    expect(states(steps)).toEqual({ train: "todo", invite: "todo", request: "waiting", approve: "waiting", watch: "waiting", result: "waiting" });
  });

  it("links a running training job to its progress page", () => {
    const steps = platformJourney({ ...empty, jobs: [job("t1", "fl_training", "running")] });
    expect(steps[0]).toMatchObject({ state: "active", action: { href: "/app/jobs/t1" } });
  });

  it("asks for an invitation once a model is active, then waits for it to be used", () => {
    const trained = { ...empty, jobs: [job("t1", "fl_training", "succeeded")], hasActiveModel: true };
    expect(nextStep(platformJourney(trained))).toMatchObject({ key: "invite", state: "todo" });
    const invited = { ...trained, invitations: [{ role: "hospital_admin", used_at: null, expires_at: "2026-12-12T00:00:00Z" }] };
    expect(nextStep(platformJourney(invited))).toMatchObject({ key: "invite", state: "waiting" });
    const expired = { ...trained, invitations: [{ role: "hospital_admin", used_at: null, expires_at: "2026-12-01T00:00:00Z" }] };
    expect(nextStep(platformJourney(expired))).toMatchObject({ key: "invite", state: "todo" });
  });

  it("points at submitted requests to approve", () => {
    const steps = platformJourney({
      ...empty,
      jobs: [job("t1", "fl_training", "succeeded")],
      hasActiveModel: true,
      invitations: [{ role: "hospital_admin", used_at: "2026-12-10T09:00:00Z", expires_at: "2026-12-12T00:00:00Z" }],
      deletions: [request("submitted")],
    });
    expect(nextStep(steps)).toMatchObject({ key: "approve", state: "todo", action: { href: "/app/deletions" } });
  });

  it("follows the unlearning live, then reports the whole cycle done", () => {
    const base = {
      ...empty,
      hasActiveModel: true,
      invitations: [{ role: "hospital_admin", used_at: "2026-12-10T09:00:00Z", expires_at: "2026-12-12T00:00:00Z" }],
    };
    const running = platformJourney({ ...base, jobs: [job("u1", "unlearn", "running"), job("t1", "fl_training", "succeeded")], deletions: [request("running", "u1")] });
    expect(nextStep(running)).toMatchObject({ key: "watch", state: "active", action: { href: "/unlearning/u1" } });
    const done = platformJourney({
      ...base,
      jobs: [job("u1", "unlearn", "succeeded"), job("t1", "fl_training", "succeeded")],
      deletions: [request("completed", "u1")],
      derivedVersions: 1,
    });
    expect(nextStep(done)).toBeNull();
  });

  it("reports a deletion where no strategy passed verification", () => {
    const steps = platformJourney({ ...empty, hasActiveModel: true, jobs: [job("u1", "unlearn", "succeeded")], deletions: [request("failed", "u1")] });
    expect(steps.find((s) => s.key === "watch")).toMatchObject({ state: "failed" });
    expect(steps.find((s) => s.key === "result")).toMatchObject({ state: "waiting" });
  });
});

describe("hospital admin journey", () => {
  const input = { jobs: [] as JobLike[], hasActiveModel: false, derivedVersions: 0, deletions: [] as DeletionLike[] };

  it("waits for a platform admin to train first", () => {
    const steps = hospitalJourney(input);
    expect(steps[0]).toMatchObject({ key: "train", state: "waiting" });
    expect(steps[0]!.action).toBeUndefined();
    expect(steps[1]).toMatchObject({ key: "create", state: "waiting" });
  });

  it("guides create, submit and approval", () => {
    const trained = { ...input, hasActiveModel: true };
    expect(nextStep(hospitalJourney(trained))).toMatchObject({ key: "create", state: "todo", action: { href: "/app/deletions" } });
    expect(nextStep(hospitalJourney({ ...trained, deletions: [request("draft")] }))).toMatchObject({ key: "submit", state: "todo" });
    expect(nextStep(hospitalJourney({ ...trained, deletions: [request("submitted")] }))).toMatchObject({ key: "approve", state: "waiting" });
    expect(nextStep(hospitalJourney({ ...trained, deletions: [request("rejected")] }))).toMatchObject({ key: "approve", state: "failed" });
  });
});

describe("flowchart labels", () => {
  it("gives every step a short label, an icon and who does it", () => {
    const platform = platformJourney(empty);
    const hospital = hospitalJourney({ jobs: [], hasActiveModel: true, derivedVersions: 0, deletions: [] });
    for (const step of [...platform, ...hospital]) {
      expect(step.short.length).toBeGreaterThan(0);
      expect(step.short.length).toBeLessThanOrEqual(10);
      expect(step.icon).toBeTruthy();
    }
    expect(platform.map((s) => s.actor)).toEqual(["platform_admin", "platform_admin", "hospital_admin", "platform_admin", "system", "system"]);
    expect(hospital.map((s) => s.actor)).toEqual(["platform_admin", "hospital_admin", "hospital_admin", "platform_admin", "system", "system"]);
  });
});

describe("access requests", () => {
  const invite = (email: string, created_at: string, expires_at: string, used_at: string | null = null) => ({ email, created_at, expires_at, used_at });

  it("reads new, invited, accepted and expired from invitations to the same email", () => {
    expect(accessStatus("ada@example.test", [], NOW).status).toBe("new");
    const open = invite("ADA@example.test ", "2026-12-10T08:00:00Z", "2026-12-12T00:00:00Z");
    expect(accessStatus("ada@example.test", [open], NOW).status).toBe("invited");
    const lapsed = invite("ada@example.test", "2026-11-01T08:00:00Z", "2026-11-04T00:00:00Z");
    expect(accessStatus("ada@example.test", [lapsed], NOW).status).toBe("expired");
    const used = invite("ada@example.test", "2026-11-01T08:00:00Z", "2026-11-04T00:00:00Z", "2026-11-02T00:00:00Z");
    expect(accessStatus("ada@example.test", [open, used], NOW)).toMatchObject({ status: "accepted", invitation: used });
    expect(accessStatus("grace@example.test", [open], NOW).status).toBe("new");
  });
});

describe("training progress", () => {
  const ev = (id: number, type: string, payload: Record<string, unknown>) => ({ id, type, ts: `2026-12-10T10:00:${String(id).padStart(2, "0")}Z`, payload });

  it("builds rounds from recorded events only", () => {
    const events = [
      ev(1, "job.started", { type: "fl_training" }),
      ev(2, "fl.round_started", { round: 1, participants: ["hospital_a", "hospital_b"] }),
      ev(3, "fl.client_update", { round: 1, client_id: "hospital_a", num_samples: 100, train_accuracy: 0.5, train_loss: 1.2 }),
      ev(4, "fl.round_aggregated", { round: 1, participants: ["hospital_a", "hospital_b"], val_accuracy: 0.41 }),
      ev(5, "fl.round_started", { round: 2, participants: ["hospital_a", "hospital_b", "hospital_c"] }),
    ];
    const view = readTraining(events, 8);
    expect(view).toMatchObject({ completed: 1, current: 2, total: 8, outcome: null, version: null });
    expect(view.rounds[0]).toMatchObject({ round: 1, valAccuracy: 0.41, clients: [{ clientId: "hospital_a", numSamples: 100 }] });
    expect(view.rounds[1]).toMatchObject({ round: 2, participants: ["hospital_a", "hospital_b", "hospital_c"], aggregatedAt: null });
  });

  it("reports the promoted version and the final status", () => {
    const view = readTraining(
      [
        ev(3, "job.succeeded", { result: { model_version: 0 } }),
        ev(2, "model.version_created", { version: 0, test_accuracy: 0.76 }),
        ev(1, "fl.round_aggregated", { round: 1, participants: ["hospital_a"], val_accuracy: 0.7 }),
      ],
      null,
    );
    expect(view).toMatchObject({ completed: 1, current: null, outcome: "succeeded", version: { version: 0, testAccuracy: 0.76 } });
    expect(readTraining([ev(1, "job.failed", { error: "boom" })], 8)).toMatchObject({ outcome: "failed", error: "boom" });
  });

  it("takes total rounds from the queued params, else from the result", () => {
    expect(totalRounds({ params: { config: "x.yaml", rounds: 8 } })).toBe(8);
    expect(totalRounds({ params: { config: "x.yaml" }, result: { rounds: 6 } })).toBe(6);
    expect(totalRounds({ params: { config: "x.yaml" }, result: null })).toBeNull();
  });
});
