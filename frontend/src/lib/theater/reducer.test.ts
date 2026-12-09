import { describe, expect, it } from "vitest";

import { events, snapshot } from "@/test/fixtures/theater";
import { CELLS, allocate, currentPhase, dissolvedCount, layoutOf, phaseItems, phaseOf, sceneOf, shownModel } from "@/lib/theater/derive";
import { fingerprint } from "@/lib/theater/fingerprint";
import { initialState, reduce, stateAt } from "@/lib/theater/reducer";
import { buildTimeline } from "@/lib/theater/timeline";
import { currentJobStatus } from "@/lib/theater/use-theater";

const timeline = buildTimeline(snapshot, events);
const at = (type: string, nth = 1) => {
  let seen = 0;
  const index = timeline.findIndex((entry) => entry.type === type && (seen += 1) === nth);
  if (index < 0) throw new Error(`no ${type} #${nth}`);
  return stateAt(timeline, index + 1);
};

describe("Theater reducer: event sequence -> scene state", () => {
  it("walks the real phase order, one phase per arriving entry", () => {
    const phases = timeline.map((_, i) => currentPhase(stateAt(timeline, i + 1)));
    const collapsed = phases.filter((phase, i) => phase !== phases[i - 1]);
    expect(collapsed).toEqual([
      "request",
      "reference",
      "policy",
      "influence",
      "subtract",
      "repair",
      "verify",
      "escalation",
      "policy",
      "rollback",
      "verify",
      "result",
    ]);
    expect(currentPhase(initialState)).toBe("federation");
  });

  it("records the workflow from DB records before the job's events", () => {
    const state = at("job.started");
    expect(state.workflow.submitted?.by?.email).toBe("admin-c@test.invalid");
    expect(state.workflow.approved?.by?.email).toBe("root@test.invalid");
    expect(state.workflow.decideStepUp?.ts).toBe(snapshot.workflow?.decide_step_up_at);
    expect(state.attempts).toEqual([]);
  });

  it("never shows a step before its event: nothing dissolves until subtraction runs", () => {
    const decided = at("policy.decided");
    expect(decided.attempts[0]?.influence).toBeNull();
    expect(shownModel(decided).removal).toBe(0);

    // Energy-weighted: head (3^2=9) fully, features.4 (4^2=16) at scale 0.5 -> (9 + 8) / 25.
    expect(shownModel(at("unlearn.step", 1)).removal).toBeCloseTo(9 / 25);
    expect(shownModel(at("unlearn.step", 2)).removal).toBeCloseTo(17 / 25);
  });

  it("rejects, escalates, and promotes only what passed", () => {
    const rejected = at("verify.metrics", 1);
    expect(shownModel(rejected).kind).toBe("rejected");
    expect(rejected.attempts[0]?.verification?.failed).toEqual(["utility", "forgetting", "distance"]);

    // Rollback restarts from before the hospital joined: its influence is back until v2 exists.
    expect(shownModel(at("policy.decided", 2)).removal).toBe(0);
    expect(shownModel(at("rollback.round", 2)).removal).toBe(0);
    expect(shownModel(at("model.version_created", 2)).removal).toBe(1);

    const done = stateAt(timeline);
    expect(done.finished).toMatchObject({ status: "succeeded", promotedVersion: 2 });
    expect(shownModel(done)).toMatchObject({ kind: "promoted", removal: 1 });
    expect(phaseItems(done).map((item) => item.id)).toEqual([
      "created",
      "submitted",
      "approved",
      "started",
      "reference",
      "policy-1",
      "influence-1",
      "subtract-1",
      "repair-1",
      "version-1",
      "verify-1",
      "escalation-1",
      "policy-2",
      "rollback-2",
      "version-2",
      "verify-2",
      "result",
    ]);
  });

  it("is deterministic: live (incremental, duplicated, out of order) equals replay", () => {
    const replay = stateAt(timeline);
    const shuffled = [...events].reverse();
    const live = buildTimeline(snapshot, [...shuffled, ...events.slice(0, 5)]).reduce(reduce, initialState);
    expect(fingerprint(live)).toBe(fingerprint(replay));
    expect(fingerprint(stateAt(timeline, 10))).not.toBe(fingerprint(replay));
  });

  it("counts unknown event types instead of animating them", () => {
    const extra = buildTimeline(snapshot, [...events, { id: 99, job_id: snapshot.job.id, ts: snapshot.job.created_at, payload: {}, type: "something.new" }]);
    const state = stateAt(extra);
    expect(state.unknown).toBe(1);
    expect(state.attempts).toHaveLength(2);
    expect(phaseOf("something.new")).toBe("federation");
  });
});

describe("Theater scene inputs: only recorded entries move the scene", () => {
  const layout = layoutOf(snapshot);
  const target = layout.participants.findIndex((p) => p.is_target);
  const others = layout.participants.map((_, i) => i).filter((i) => i !== target);

  it("lights the hospital's cubes on influence_loaded and dissolves them only with subtraction", () => {
    expect(sceneOf(at("policy.decided"), layout)).toMatchObject({ lit: false, dissolved: 0 });
    expect(sceneOf(at("unlearn.influence_loaded"), layout)).toMatchObject({ lit: true, dissolved: 0 });
    const first = sceneOf(at("unlearn.step", 1), layout).dissolved;
    const second = sceneOf(at("unlearn.step", 2), layout).dissolved;
    expect(first).toBe(Math.round((9 / 25) * layout.targetCells));
    expect(second).toBeGreaterThan(first);
  });

  it("pulses the remaining hospitals on their rounds and sweeps once per verification", () => {
    expect(sceneOf(at("repair.round"), layout).pulse).toMatchObject({ owners: others, flow: true });
    expect(sceneOf(at("reference.round"), layout).pulse).toMatchObject({ owners: others, flow: false });
    expect(sceneOf(at("unlearn.step", 1), layout).pulse).toBeNull();
    expect(sceneOf(at("verify.metrics", 1), layout).scan).toMatchObject({ passed: false });
    expect(sceneOf(at("verify.metrics", 2), layout).scan).toMatchObject({ passed: true });
    expect(sceneOf(at("escalation.triggered"), layout).scan).toBeNull();
  });

  it("restores the cubes while a rollback runs, then removes them all when its version is promoted", () => {
    expect(sceneOf(at("rollback.round", 1), layout).dissolved).toBe(0);
    const done = sceneOf(stateAt(timeline), layout);
    expect(done.model.kind).toBe("promoted");
    expect(done.dissolved).toBe(layout.targetCells);
    expect(done.lit).toBe(false);
  });
});

describe("Theater header status", () => {
  it("moves the loaded status forward with job events only", () => {
    expect(currentJobStatus("queued", [])).toBe("queued");
    expect(currentJobStatus("queued", events.slice(0, 2))).toBe("running");
    expect(currentJobStatus("queued", events)).toBe("succeeded");
    expect(currentJobStatus("succeeded", events.slice(0, 2))).toBe("succeeded");
  });
});

describe("Theater layout: cubes proportional to measured influence", () => {
  it("allocates exactly 100 cubes by largest remainder", () => {
    expect(allocate([0.35, 0.33, 0.32], CELLS)).toEqual([35, 33, 32]);
    expect(allocate([1, 1, 1], CELLS)).toEqual([34, 33, 33]);
    expect(allocate([0, 0], CELLS)).toEqual([0, 0]);
  });

  it("splits the target's cubes over its recorded rounds and dissolves them in order", () => {
    const layout = layoutOf(snapshot);
    expect(layout.cells).toHaveLength(CELLS);
    expect(new Set(layout.cells.map((c) => c.index)).size).toBe(CELLS);
    expect(layout.targetCells).toBe(32);
    const rounds = layout.cells.filter((c) => c.target).map((c) => c.round);
    expect(new Set(rounds)).toEqual(new Set([3, 4, 5, 6, 7, 8]));
    expect(dissolvedCount(layout, 17 / 25)).toBe(22);
    expect(dissolvedCount(layout, null)).toBe(0);
    // Same snapshot, same positions: live and replay draw identical grids.
    expect(layoutOf(snapshot).cells).toEqual(layout.cells);
  });
});
