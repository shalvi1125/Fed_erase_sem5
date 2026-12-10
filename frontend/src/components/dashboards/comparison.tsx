"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { type ComparedModel, type ModelKind, compareModels, cost, formatBytes, formatSeconds, readOutcome } from "@/components/app/outcome";
import { Panel, QueryView, Table, formatDate, percent } from "@/components/app/ui";
import { ColumnChart, LegendItem } from "@/components/charts/bars";
import { TheaterLink } from "@/components/dashboards/shared";
import { Database, Gauge, Target } from "@/components/ui/icons";
import { api, call, type Schemas } from "@/lib/api/client";

/** Fixed identity colours (validated series palette), always shown with labels. */
export const MODEL_COLOR: Record<ModelKind, string> = {
  original: "var(--color-series-1)",
  unlearned: "var(--color-series-2)",
  retrained: "var(--color-series-3)",
};

const ratio = (v: number | null) => (v === null ? "—" : v.toFixed(2));

/** Short column names: the legend and the header say which version each one is. */
const SHORT: Record<ModelKind, string> = { original: "Original", unlearned: "Unlearned", retrained: "Retrained" };

/** The three graphs asked for: accuracy, forgetting, storage. Everything else is under "Show the numbers". */
function Charts({ models }: { models: ComparedModel[] }) {
  const bars = (value: (m: ComparedModel) => number | null, display: (v: number | null) => string) =>
    models.map((m) => ({ key: m.kind, label: SHORT[m.kind], value: value(m), display: display(value(m)), color: MODEL_COLOR[m.kind] }));
  const retrainedTarget = models.find((m) => m.kind === "retrained")?.targetAccuracy ?? null;
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <ColumnChart title="Accuracy" hint="Test set · higher is better" icon={<Gauge size={17} />} max={1} bars={bars((m) => m.testAccuracy, percent)} />
      <ColumnChart
        title="Forgetting"
        hint="Accuracy on the removed hospital's data"
        icon={<Target size={17} />}
        max={1}
        bars={bars((m) => m.targetAccuracy, percent)}
        marker={retrainedTarget === null ? null : { value: retrainedTarget, label: "goal = retrained" }}
        delay={0.15}
      />
      <ColumnChart title="Storage" hint="Kept to make unlearning possible" icon={<Database size={17} />} bars={bars((m) => m.cost?.storageBytes ?? null, formatBytes)} delay={0.3} />
    </div>
  );
}

function NumbersTable({ models }: { models: ComparedModel[] }) {
  return (
    <details className="mt-3 text-[12.5px]">
      <summary className="cursor-pointer text-text-dim hover:text-text-muted">Show the numbers</summary>
      <div className="mt-2">
        <Table label="Original, unlearned and retrained models" head={["Model", "Test acc.", "Removed hospital's data acc.", "Distance to retrained", "Time", "Communication", "Storage"]}>
          {models.map((m) => (
            <tr key={m.kind}>
              <td>{m.label}</td>
              <td>{percent(m.testAccuracy)}</td>
              <td>{percent(m.targetAccuracy)}</td>
              <td>{ratio(m.distanceRatio)}</td>
              <td className="text-text-muted">{formatSeconds(m.cost?.wallSeconds)}</td>
              <td className="text-text-muted">{formatBytes(m.cost?.bytesCommunicated ?? null)}</td>
              <td className="text-text-muted">{formatBytes(m.cost?.storageBytes ?? null)}</td>
            </tr>
          ))}
        </Table>
      </div>
    </details>
  );
}

type Deletion = Schemas["DeletionOut"];

/**
 * Original vs unlearned vs retrained for one finished deletion (newest first, with
 * chips to switch), as three column charts of real measurements; numbers on demand.
 */
export function ComparisonPanel() {
  const deletions = useQuery({ queryKey: ["deletions"], queryFn: () => call((headers) => api.GET("/deletion-requests", { headers })) });
  const hospitals = useQuery({ queryKey: ["hospitals"], queryFn: () => call((headers) => api.GET("/hospitals", { headers })) });
  const done = (deletions.data ?? [])
    .filter((r) => r.result && r.unlearn_job_id)
    .sort((a, b) => (b.completed_at ?? b.created_at).localeCompare(a.completed_at ?? a.created_at));
  const trainingIds = [...new Set(done.map((r) => r.training_job_id).filter((id): id is string => id !== null))];
  const trainingJobs = useQueries({
    queries: trainingIds.map((id) => ({
      queryKey: ["jobs", id],
      queryFn: () => call((headers) => api.GET("/jobs/{job_id}", { params: { path: { job_id: id } }, headers })),
    })),
  });
  const trainingCost = new Map(trainingIds.map((id, i) => [id, cost(trainingJobs[i]?.data?.result?.cost)]));
  const names = new Map((hospitals.data ?? []).map((h) => [h.id, h.name.replace(/\s*\(.*\)$/, "")]));
  const [picked, setPicked] = useState<string | null>(null);
  const shown: Deletion | undefined = done.find((r) => r.id === picked) ?? done[0];

  return (
    <Panel
      title="Original vs unlearned vs retrained"
      description="Measured, not proven."
      actions={
        <div className="flex flex-wrap items-center gap-3">
          <LegendItem color={MODEL_COLOR.original}>Original</LegendItem>
          <LegendItem color={MODEL_COLOR.unlearned}>Unlearned</LegendItem>
          <LegendItem color={MODEL_COLOR.retrained}>Retrained</LegendItem>
        </div>
      }
    >
      <QueryView
        query={{ ...deletions, data: deletions.isPending ? undefined : done }}
        empty={{ title: "No finished deletions yet", body: "Charts appear here when an approved deletion's unlearning finishes." }}
      >
        {() => {
          if (!shown) return null;
          const outcome = readOutcome(shown.result ?? {});
          const models = compareModels(outcome, shown.training_job_id ? (trainingCost.get(shown.training_job_id) ?? null) : null);
          const promoted = outcome.attempts.find((a) => a.passed && a.version === outcome.promotedVersion);
          return (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-2 text-[12.5px]">
                {done.length > 1
                  ? done.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        aria-pressed={r.id === shown.id}
                        onClick={() => setPicked(r.id)}
                        className={`rounded-full border px-3 py-1 transition-colors ${
                          r.id === shown.id ? "border-glow-300/60 bg-blue-700/25 text-text" : "border-line text-text-muted hover:border-line-strong"
                        }`}
                      >
                        {names.get(r.hospital_id) ?? "Hospital"} · {formatDate(r.completed_at ?? r.decided_at)}
                      </button>
                    ))
                  : (
                      <span className="text-text-muted">
                        <span className="text-text">{names.get(shown.hospital_id) ?? "Hospital"}</span> · {formatDate(shown.completed_at ?? shown.decided_at)}
                      </span>
                    )}
                <span className="text-text-dim">·</span>
                <span className="text-text-muted">{promoted ? `kept ${promoted.strategy.replace(/_/g, " ")}` : outcome.outcome}</span>
                {shown.unlearn_job_id ? (
                  <>
                    <span className="text-text-dim">·</span>
                    <TheaterLink jobId={shown.unlearn_job_id} live={false} />
                  </>
                ) : null}
              </div>
              <Charts models={models} />
              <NumbersTable models={models} />
            </>
          );
        }}
      </QueryView>
    </Panel>
  );
}
