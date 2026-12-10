import { render, screen } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import { beforeAll, describe, expect, it } from "vitest";

import { ChainStrip } from "@/components/app/audit-chain";
import { BarChart, ColumnChart } from "@/components/charts/bars";
import { VersionLineage } from "@/components/dashboards/shared";
import { FederationLive } from "@/components/training/federation";
import { TrainingSteps, stepStates } from "@/components/training/steps";
import type { Schemas } from "@/lib/api/client";
import { type TrainingEvent, federationFrame, readTraining, trainingStage } from "@/lib/training";

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

let id = 0;
const ev = (type: string, payload: Record<string, unknown>, ts = "2026-12-10T10:00:00Z"): TrainingEvent => ({ id: ++id, type, ts, payload });
const dataset = ev("fl.dataset", { name: "pathmnist", hospitals: 3, rounds: 3, train_samples: 9000, test_samples: 7180 });
const ready = ["hospital_a", "hospital_b", "hospital_c"].map((c) => ev("fl.client_ready", { client_id: c, num_samples: 3000, join_round: 1 }));
const started = ev("job.started", {});
const r1 = ev("fl.round_started", { round: 1, participants: ["hospital_a", "hospital_b", "hospital_c"] });
const r1a = ev("fl.client_update", { round: 1, client_id: "hospital_a", num_samples: 3000, train_accuracy: 0.62 });
const r1agg = ev("fl.round_aggregated", { round: 1, val_accuracy: 0.66 }, "2026-12-10T10:00:12Z");

const label = (clientId: string) => clientId.replace("hospital_", "Hospital ").toUpperCase();

describe("FederationLive", () => {
  it("flows weights down to hospitals still training and an update up from the one that sent", () => {
    const view = readTraining([started, dataset, ...ready, r1, r1a], null);
    const { container } = render(<FederationLive frame={federationFrame(view, trainingStage(view, "running"))} total={3} label={label} still={false} />);
    expect(container.querySelector("[data-federation]")!.getAttribute("data-federation")).toBe("collecting");
    expect([...container.querySelectorAll("[data-node]")].map((n) => n.getAttribute("data-node"))).toEqual(["sent", "training", "training"]);
    expect(container.querySelectorAll('[data-loop="down"]').length).toBe(2);
    expect(container.querySelectorAll('[data-loop="up"]').length).toBe(1);
    expect(screen.getByText(/62\.0% local acc/)).toBeTruthy();
    expect(screen.getByText(/round 1/)).toBeTruthy();
  });

  it("shows the averaged model's validation accuracy and stops the packets", () => {
    const view = readTraining([started, dataset, ...ready, r1, r1a, r1agg], null);
    const { container } = render(<FederationLive frame={federationFrame(view, trainingStage(view, "running"))} total={3} label={label} still={false} />);
    expect(container.querySelector("[data-federation]")!.getAttribute("data-federation")).toBe("averaged");
    expect(screen.getByText(/66\.0% on validation/)).toBeTruthy();
    expect(container.querySelectorAll('[data-loop="down"], [data-loop="up"]').length).toBe(0);
  });

  it("draws no looping motion when still (reduced motion) but keeps every state", () => {
    const view = readTraining([started, dataset, ...ready, r1, r1a], null);
    const { container } = render(<FederationLive frame={federationFrame(view, trainingStage(view, "running"))} total={3} label={label} still />);
    expect(container.querySelectorAll("[data-loop]").length).toBe(0);
    expect(container.querySelectorAll("[data-node]").length).toBe(3);
  });
});

describe("TrainingSteps", () => {
  it("marks finished, active and waiting steps from the run's events", () => {
    const view = readTraining([started, dataset, ...ready, r1, r1a], null);
    const { container } = render(<TrainingSteps stage={trainingStage(view, "running")} view={view} datasetTitle="PathMNIST" still={false} />);
    const states = Object.fromEntries([...container.querySelectorAll("[data-step]")].map((li) => [li.getAttribute("data-step"), li.getAttribute("data-state")]));
    expect(states).toEqual({ preparing: "done", training: "active", checking: "waiting", testing: "waiting" });
    expect(screen.getByText("Round 1 of 3")).toBeTruthy();
    expect(screen.getByText(/PathMNIST · 3 hospitals · 9,000 images/)).toBeTruthy();
    expect(container.querySelectorAll('[data-loop="pulse"]').length).toBe(1);
  });

  it("puts a failure on the step the run had reached", () => {
    const view = readTraining([started, dataset, r1, r1agg, ev("job.failed", { error: "boom" })], null);
    expect(stepStates(trainingStage(view, "failed"), view)).toEqual({ preparing: "done", training: "failed", checking: "waiting", testing: "waiting" });
  });

  it("is all done once the version exists", () => {
    const view = readTraining([started, dataset, r1, r1agg, ev("model.version_created", { version: 0, test_accuracy: 0.7 })], null);
    expect(Object.values(stepStates(trainingStage(view, "succeeded"), view))).toEqual(["done", "done", "done", "done"]);
  });
});

const entry = (n: number, hash: string, prev: string, action = "deletion.approved"): Schemas["AuditEntryOut"] => ({
  id: n,
  ts: "2026-12-10T10:00:00Z",
  actor_id: null,
  actor_role: "platform_admin",
  tenant_id: null,
  action,
  target_type: null,
  target_id: null,
  payload: {},
  payload_hash: "p",
  prev_hash: prev,
  hash,
});

describe("ChainStrip", () => {
  it("links blocks whose prev_hash is the previous block's hash, oldest first", () => {
    const { container } = render(<ChainStrip entries={[entry(3, "h3", "h2"), entry(1, "h1", "h0"), entry(2, "h2", "h1")]} />);
    const items = [...container.querySelectorAll("li")];
    expect(items.map((li) => li.querySelector("p span")?.textContent)).toEqual(["#1", "#2", "#3"]);
    expect(items.map((li) => li.getAttribute("data-linked"))).toEqual([null, "true", "true"]);
    expect(screen.getAllByText("deletion approved").length).toBe(3);
  });

  it("draws a dotted gap when entries the viewer cannot see sit in between", () => {
    const { container } = render(<ChainStrip entries={[entry(7, "h7", "h6"), entry(4, "h4", "h3")]} />);
    expect([...container.querySelectorAll("li")].map((li) => li.getAttribute("data-linked"))).toEqual([null, "false"]);
  });

  it("shows only the newest entries", () => {
    const entries = Array.from({ length: 8 }, (_, i) => entry(i + 1, `h${i + 1}`, `h${i}`));
    const { container } = render(<ChainStrip entries={entries} max={5} />);
    expect(container.querySelectorAll("li").length).toBe(5);
    expect(container.textContent).toContain("#8");
    expect(container.textContent).not.toContain("#3");
  });
});

describe("BarChart", () => {
  it("labels every bar, shows unmeasured values as a dash and draws the goal marker", () => {
    render(
      <BarChart
        title="Forgetting"
        bars={[
          { key: "a", label: "Original", value: 0.9, display: "90.0%", color: "var(--color-series-1)" },
          { key: "b", label: "Unlearned", value: null, display: "—", color: "var(--color-series-2)" },
        ]}
        marker={{ value: 0.68, label: "Goal: the retrained model's value" }}
      />,
    );
    expect(screen.getByText("Original")).toBeTruthy();
    expect(screen.getByText("90.0%")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.getByText(/Goal: the retrained/)).toBeTruthy();
  });
});

describe("VersionLineage", () => {
  const version = (v: number, status: string, parent: number | null, strategy: string): Schemas["ModelVersionOut"] => ({
    id: `id-${v}`,
    training_job_id: "t",
    version: v,
    strategy,
    parent_version: parent,
    status,
    state_sha256: "abc",
    test_accuracy: 0.7 + v / 100,
    created_by_job_id: null,
    created_at: `2026-12-10T10:0${v}:00Z`,
  });

  it("shows versions in order with their parent, strategy and accuracy", () => {
    render(<VersionLineage versions={[version(1, "rejected", 0, "fed_erase"), version(0, "archived", null, "fedavg"), version(2, "active", 0, "rollback")]} />);
    const cards = screen.getAllByRole("listitem");
    expect(cards.map((c) => c.textContent?.match(/v\d/)?.[0])).toEqual(["v0", "v1", "v2"]);
    expect(screen.getByText("FedErase")).toBeTruthy();
    expect(screen.getByText("trained by FedAvg")).toBeTruthy();
    expect(screen.getAllByText("from v0").length).toBe(2);
    expect(screen.getByText("72.0%")).toBeTruthy();
  });
});

describe("ColumnChart", () => {
  it("draws one named column per model with its value on top, a dash when unmeasured, and the goal line", () => {
    const { container } = render(
      <ColumnChart
        title="Forgetting"
        max={1}
        bars={[
          { key: "original", label: "Original", value: 0.9, display: "90.0%", color: "var(--color-series-1)" },
          { key: "unlearned", label: "Unlearned", value: 0.7, display: "70.0%", color: "var(--color-series-2)" },
          { key: "retrained", label: "Retrained", value: null, display: "—", color: "var(--color-series-3)" },
        ]}
        marker={{ value: 0.68, label: "goal = retrained" }}
      />,
    );
    for (const text of ["Original", "Unlearned", "Retrained", "90.0%", "70.0%", "—", "goal = retrained"]) expect(screen.getByText(text)).toBeTruthy();
    expect((container.querySelector("[data-marker]") as HTMLElement).style.bottom).toBe("68%");
  });
});
