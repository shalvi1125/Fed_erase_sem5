import { describe, expect, it } from "vitest";

import { type TrainingEvent, federationFrame, readTraining, reachedStep, secondsLeft, totalRounds, trainingStage } from "./training";

// Test fixtures shaped like the payloads jobs/training.py and the FedAvg hooks record.
let id = 0;
const ev = (type: string, payload: Record<string, unknown>, ts = "2026-12-10T10:00:00Z"): TrainingEvent => ({ id: ++id, type, ts, payload });

const DATASET = ev("fl.dataset", {
  name: "pathmnist",
  class_names: ["adipose", "background"],
  channels: 3,
  image_size: 28,
  train_samples: 9000,
  val_samples: 900,
  test_samples: 7180,
  class_counts: [5000, 4000],
  hospitals: 3,
  rounds: 2,
  local_epochs: 1,
  batch_size: 64,
  learning_rate: 0.01,
  optimizer: "sgd",
  model: "small_cnn",
});
const READY = ["hospital_a", "hospital_b", "hospital_c"].map((client, i) =>
  ev("fl.client_ready", { client_id: client, num_samples: 3000, class_counts: [1700, 1300], join_round: i === 2 ? 2 : 1, val_samples: 300 }),
);
const STARTED = ev("job.started", {});
const R1_START = ev("fl.round_started", { round: 1, participants: ["hospital_a", "hospital_b"] }, "2026-12-10T10:00:00Z");
const R1_A = ev("fl.client_update", { round: 1, client_id: "hospital_a", num_samples: 3000, train_accuracy: 0.61, train_loss: 1.1 });
const R1_B = ev("fl.client_update", { round: 1, client_id: "hospital_b", num_samples: 3000, train_accuracy: 0.58, train_loss: 1.2 });
const R1_AGG = ev("fl.round_aggregated", { round: 1, val_accuracy: 0.64 }, "2026-12-10T10:00:10Z");
const R2_START = ev("fl.round_started", { round: 2, participants: ["hospital_a", "hospital_b", "hospital_c"] }, "2026-12-10T10:00:10Z");
const R2_A = ev("fl.client_update", { round: 2, client_id: "hospital_a", num_samples: 3000, train_accuracy: 0.72, train_loss: 0.8 });
const R2_AGG = ev("fl.round_aggregated", { round: 2, val_accuracy: 0.71 }, "2026-12-10T10:00:30Z");
const CHECKED = ev("fl.reconstruction_checked", { records: 5, max_abs_error: 2.4e-7, tolerance: 1e-4, passed: true });
const VERSION = ev("model.version_created", { version: 0, test_accuracy: 0.7 });
const DONE = ev("job.succeeded", {});

describe("readTraining", () => {
  it("reads the dataset, each hospital's share and the reconstruction check", () => {
    const view = readTraining([CHECKED, ...READY, DATASET, STARTED], null);
    expect(view.started).toBe(true);
    expect(view.dataset).toMatchObject({ name: "pathmnist", classNames: ["adipose", "background"], imageSize: 28, trainSamples: 9000, classCounts: [5000, 4000] });
    expect(view.clients.map((c) => c.clientId)).toEqual(["hospital_a", "hospital_b", "hospital_c"]);
    expect(view.clients[2]).toMatchObject({ numSamples: 3000, joinRound: 2 });
    expect(view.reconstruction).toEqual({ records: 5, maxAbsError: 2.4e-7, tolerance: 1e-4, passed: true });
    // No rounds queued with the job: the dataset event's round count is the total.
    expect(view.total).toBe(2);
  });

  it("keeps old jobs without the data events readable", () => {
    const view = readTraining([STARTED, R1_START, R1_A, R1_AGG], 4);
    expect(view.dataset).toBeNull();
    expect(view.clients).toEqual([]);
    expect(view.total).toBe(4);
    expect(view.completed).toBe(1);
  });

  it("takes the round total from the job, else its result", () => {
    expect(totalRounds({ params: { rounds: 6 } })).toBe(6);
    expect(totalRounds({ params: {}, result: { rounds: 3 } })).toBe(3);
    expect(totalRounds({ params: {} })).toBeNull();
  });
});

describe("trainingStage", () => {
  const stage = (events: TrainingEvent[], status: string) => trainingStage(readTraining(events, null), status);

  it("follows the run from queue to finish, one recorded event at a time", () => {
    expect(stage([], "queued")).toBe("queued");
    expect(stage([STARTED], "running")).toBe("preparing");
    expect(stage([STARTED, DATASET, ...READY], "running")).toBe("training");
    expect(stage([STARTED, DATASET, R1_START, R1_A], "running")).toBe("training");
    expect(stage([STARTED, DATASET, R1_START, R1_AGG, R2_START, R2_AGG], "running")).toBe("checking");
    expect(stage([STARTED, DATASET, R1_START, R1_AGG, R2_START, R2_AGG, CHECKED], "running")).toBe("testing");
    expect(stage([STARTED, DATASET, R1_START, R1_AGG, R2_START, R2_AGG, CHECKED, VERSION], "running")).toBe("done");
    expect(stage([STARTED, DATASET, R1_START, R1_AGG, R2_START, R2_AGG, CHECKED, VERSION, DONE], "succeeded")).toBe("done");
  });

  it("marks a failure at the step it had reached", () => {
    const failed = ev("job.failed", { error: "boom" });
    const view = readTraining([STARTED, DATASET, R1_START, R1_AGG, failed], null);
    expect(trainingStage(view, "failed")).toBe("failed");
    expect(reachedStep(view)).toBe("training");
    expect(view.error).toBe("boom");
    expect(reachedStep(readTraining([STARTED], null))).toBe("preparing");
  });
});

describe("secondsLeft", () => {
  it("is null until a round finished, then mean measured round time x rounds left", () => {
    expect(secondsLeft(readTraining([STARTED, DATASET, R1_START], null))).toBeNull();
    // Round 1 took 10 s; 1 of 2 rounds left.
    expect(secondsLeft(readTraining([STARTED, DATASET, R1_START, R1_AGG, R2_START], null))).toBe(10);
    // Rounds took 10 s and 20 s; none left.
    expect(secondsLeft(readTraining([STARTED, DATASET, R1_START, R1_AGG, R2_START, R2_AGG], null))).toBe(0);
  });
});

describe("federationFrame", () => {
  const frame = (events: TrainingEvent[], status = "running") => {
    const view = readTraining(events, null);
    return federationFrame(view, trainingStage(view, status));
  };

  it("shows the server preparing before any round", () => {
    const f = frame([STARTED, ...READY]);
    expect(f.round).toBeNull();
    expect(f.server).toBe("preparing");
    expect(f.nodes.map((n) => n.state)).toEqual(["idle", "idle", "idle"]);
  });

  it("returns an update only once it was recorded; a late joiner sits the round out", () => {
    const f = frame([STARTED, DATASET, ...READY, R1_START, R1_A]);
    expect(f.round).toBe(1);
    expect(f.server).toBe("collecting");
    expect(f.nodes.map((n) => [n.clientId, n.state])).toEqual([
      ["hospital_a", "sent"],
      ["hospital_b", "training"],
      ["hospital_c", "absent"],
    ]);
    expect(f.nodes[0]!.trainAccuracy).toBe(0.61);
    expect(f.nodes[2]!.joinRound).toBe(2);
  });

  it("averages only after aggregation and reports that round's validation accuracy", () => {
    const f = frame([STARTED, DATASET, ...READY, R1_START, R1_A, R1_B, R1_AGG]);
    expect(f.server).toBe("averaged");
    expect(f.valAccuracy).toBe(0.64);
    expect(f.nodes.map((n) => n.state)).toEqual(["sent", "sent", "absent"]);
  });

  it("a hospital admin sees only its own update; the others count as sent once averaged", () => {
    // Hospital A's view: no fl.client_ready or fl.client_update for B and C.
    const own = READY[0]!;
    const open = frame([STARTED, DATASET, own, R1_START, R1_A, R1_AGG, R2_START, R2_A]);
    expect(open.nodes.map((n) => [n.clientId, n.state])).toEqual([
      ["hospital_a", "sent"],
      ["hospital_b", "training"],
      ["hospital_c", "training"],
    ]);
    const closed = frame([STARTED, DATASET, own, R1_START, R1_A, R1_AGG, R2_START, R2_A, R2_AGG]);
    expect(closed.nodes.every((n) => n.state === "sent")).toBe(true);
    expect(closed.nodes[1]!.trainAccuracy).toBeNull();
  });

  it("shows the final model once the rounds are done", () => {
    const f = frame([STARTED, DATASET, R1_START, R1_AGG, R2_START, R2_AGG, CHECKED, VERSION, DONE], "succeeded");
    expect(f.server).toBe("final");
    expect(f.round).toBe(2);
    expect(f.valAccuracy).toBe(0.71);
  });
});
