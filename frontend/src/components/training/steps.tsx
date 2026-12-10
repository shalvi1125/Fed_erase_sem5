"use client";

import { motion } from "framer-motion";
import type { ReactNode } from "react";

import { percent } from "@/components/app/ui";
import { Alert, ChainLink, Check, Gauge, Images, Network } from "@/components/ui/icons";
import { TRAINING_STEPS, type TrainingStage, type TrainingView, reachedStep } from "@/lib/training";

type Step = (typeof TRAINING_STEPS)[number];
type StepState = "done" | "active" | "waiting" | "failed";

const ICON: Record<Step, ReactNode> = {
  preparing: <Images size={20} />,
  training: <Network size={20} />,
  checking: <ChainLink size={20} />,
  testing: <Gauge size={20} />,
};

const TITLE: Record<Step, string> = {
  preparing: "Prepare the data",
  training: "Federated rounds",
  checking: "Check stored updates",
  testing: "Test and publish",
};

export function stepStates(stage: TrainingStage, view: TrainingView): Record<Step, StepState> {
  const order = TRAINING_STEPS;
  const at = (step: Step) => order.indexOf(step);
  const states = {} as Record<Step, StepState>;
  for (const step of order) {
    if (stage === "done") states[step] = "done";
    else if (stage === "queued") states[step] = "waiting";
    else if (stage === "failed") {
      const reached = reachedStep(view);
      states[step] = at(step) < at(reached) ? "done" : at(step) === at(reached) ? "failed" : "waiting";
    } else {
      states[step] = at(step) < at(stage as Step) ? "done" : at(step) === at(stage as Step) ? "active" : "waiting";
    }
  }
  return states;
}

function caption(step: Step, state: StepState, view: TrainingView, datasetTitle: string | null): string {
  const d = view.dataset;
  switch (step) {
    case "preparing":
      if (state === "active") return "Loading the dataset and giving each hospital its slice";
      if (state === "done" && d) return `${datasetTitle ?? d.name} · ${d.hospitals ?? "—"} hospitals · ${d.trainSamples?.toLocaleString() ?? "—"} images`;
      return "Each hospital gets its own slice";
    case "training": {
      const total = view.total ?? "—";
      if (state === "active") return `Round ${view.current ?? view.completed} of ${total}`;
      if (state === "done") {
        const last = [...view.rounds].reverse().find((r) => r.valAccuracy !== null);
        return `${view.completed} rounds · ${percent(last?.valAccuracy)} validation`;
      }
      return `${total} rounds of FedAvg`;
    }
    case "checking":
      if (view.reconstruction) {
        return view.reconstruction.passed
          ? `Rebuilds the model (max error ${view.reconstruction.maxAbsError?.toExponential(1) ?? "—"})`
          : "Stored updates did not rebuild the model";
      }
      return state === "active" ? "Do the stored updates add up to the model?" : "Needed to unlearn later";
    case "testing":
      if (view.version) return `v${view.version.version} · ${percent(view.version.testAccuracy)} on ${d?.testSamples?.toLocaleString() ?? "the"} test images`;
      return state === "active" ? "Measuring on the test set" : "Becomes the active model";
  }
}

const TONE: Record<StepState, string> = {
  done: "border-success/50 bg-success/10 text-success",
  active: "border-glow-300/80 bg-blue-700/30 text-glow-100 shadow-[0_0_24px_rgb(79_139_255/0.45)]",
  waiting: "border-line bg-ink-900/40 text-text-dim",
  failed: "border-danger/60 bg-danger/10 text-danger",
};

/** The run's four steps with live captions; connectors fill behind finished steps. */
export function TrainingSteps({
  stage,
  view,
  datasetTitle,
  still,
}: {
  stage: TrainingStage;
  view: TrainingView;
  datasetTitle: string | null;
  still: boolean;
}) {
  const states = stepStates(stage, view);
  return (
    <ol className="grid grid-cols-1 gap-y-4 sm:grid-cols-4">
      {TRAINING_STEPS.map((step, i) => {
        const state = states[step];
        return (
          <li key={step} className="relative flex items-start gap-3 sm:flex-col sm:items-center sm:text-center" data-step={step} data-state={state}>
            {i < TRAINING_STEPS.length - 1 ? (
              <span aria-hidden className="absolute top-[27px] right-[calc(-50%+32px)] left-[calc(50%+32px)] hidden h-[2px] bg-line sm:block">
                <motion.span
                  className="absolute inset-0 origin-left rounded-full bg-success/60"
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: state === "done" ? 1 : 0 }}
                  transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
                />
              </span>
            ) : null}
            <span className={`relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full border ${TONE[state]}`}>
              {state === "active" && !still ? (
                <motion.span
                  aria-hidden
                  data-loop="pulse"
                  className="absolute inset-0 rounded-full border border-glow-300"
                  animate={{ scale: [1, 1.5], opacity: [0.7, 0] }}
                  transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }}
                />
              ) : null}
              {ICON[step]}
              {state === "done" || state === "failed" ? (
                <span aria-hidden className={`absolute -right-1 -bottom-1 flex h-5 w-5 items-center justify-center rounded-full text-ink-900 ${state === "done" ? "bg-success" : "bg-danger"}`}>
                  {state === "done" ? <Check size={12} strokeWidth={2.6} /> : <Alert size={11} strokeWidth={2.4} />}
                </span>
              ) : null}
            </span>
            <span className="min-w-0 pt-1 sm:pt-0">
              <span className="block text-[13.5px] text-text">{TITLE[step]}</span>
              <span className="block text-[11.5px] leading-snug text-text-muted">{caption(step, state, view, datasetTitle)}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
