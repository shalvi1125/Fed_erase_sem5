"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import { Fragment } from "react";

import { type CostView, cost, formatBytes, points, readOutcome } from "@/components/app/outcome";
import { Panel, QueryView, Table, formatDate, percent, shortId } from "@/components/app/ui";
import { TheaterLink } from "@/components/dashboards/shared";
import { api, call } from "@/lib/api/client";

type Num = number | null | undefined;

export function formatSeconds(value: Num): string {
  if (value === null || value === undefined) return "—";
  if (value < 60) return `${value.toFixed(1)} s`;
  return `${Math.floor(value / 60)}m ${Math.round(value % 60)}s`;
}

const fixed = (v: Num) => (typeof v === "number" ? v.toFixed(3) : "—");

function CostCells({ value }: { value: CostView | null }) {
  return (
    <>
      <td className="text-text-muted">{formatSeconds(value?.wallSeconds)}</td>
      <td className="text-text-muted">{formatBytes(value?.bytesCommunicated ?? null)}</td>
      <td className="text-text-muted">{formatBytes(value?.storageBytes ?? null)}</td>
    </>
  );
}

/**
 * Original vs unlearned vs retrained, per finished deletion: accuracy, forgetting,
 * distance to the retrained reference, time, communication and storage, all as
 * measured by the job (missing measurements stay "—").
 */
export function ComparisonPanel() {
  const deletions = useQuery({ queryKey: ["deletions"], queryFn: () => call((headers) => api.GET("/deletion-requests", { headers })) });
  const hospitals = useQuery({ queryKey: ["hospitals"], queryFn: () => call((headers) => api.GET("/hospitals", { headers })) });
  const done = (deletions.data ?? []).filter((r) => r.result && r.unlearn_job_id);
  const trainingIds = [...new Set(done.map((r) => r.training_job_id).filter((id): id is string => id !== null))];
  const trainingJobs = useQueries({
    queries: trainingIds.map((id) => ({
      queryKey: ["jobs", id],
      queryFn: () => call((headers) => api.GET("/jobs/{job_id}", { params: { path: { job_id: id } }, headers })),
    })),
  });
  const trainingCost = new Map(trainingIds.map((id, i) => [id, cost(trainingJobs[i]?.data?.result?.cost)]));
  const names = new Map((hospitals.data ?? []).map((h) => [h.id, h.name]));

  return (
    <Panel
      title="Original vs unlearned vs retrained"
      description="Per finished deletion. Forgetting = accuracy on the withdrawing hospital's data (gap to the retrained reference in brackets); distance = ‖model − reference‖ / ‖original − reference‖. Storage = stored artefacts the method needs."
    >
      <QueryView
        query={{ ...deletions, data: deletions.isPending ? undefined : done }}
        empty={{
          title: "No finished deletions yet",
          body: "When a hospital's deletion request is approved and its unlearning job finishes, its measurements are compared here.",
        }}
      >
        {(rows) => (
          <Table label="Original, unlearned and retrained models" head={["Model", "Test acc.", "Forgetting", "Distance", "Time", "Communication", "Storage"]}>
            {rows.map((r) => {
              const outcome = readOutcome(r.result ?? {});
              const promoted = outcome.attempts.find((a) => a.passed && a.version === outcome.promotedVersion) ?? null;
              const refTarget = outcome.reference?.targetAccuracy ?? null;
              const origTarget = outcome.original?.targetAccuracy ?? null;
              return (
                <Fragment key={r.id}>
                  <tr>
                    <td colSpan={7} className="bg-text/[0.03] text-[12px] text-text-muted">
                      <span className="text-text">{names.get(r.hospital_id) ?? shortId(r.hospital_id)}</span> · request #{shortId(r.id)} · {outcome.outcome} ·{" "}
                      {formatDate(r.completed_at ?? r.decided_at)} {r.unlearn_job_id ? <>· <TheaterLink jobId={r.unlearn_job_id} live={false} /></> : null}
                    </td>
                  </tr>
                  <tr>
                    <td>Original v0</td>
                    <td>{percent(outcome.original?.testAccuracy)}</td>
                    <td>
                      {percent(origTarget)}{" "}
                      <span className="text-text-dim">{origTarget !== null && refTarget !== null ? `(${points(origTarget - refTarget)})` : ""}</span>
                    </td>
                    <td>1.000</td>
                    <CostCells value={r.training_job_id ? (trainingCost.get(r.training_job_id) ?? null) : null} />
                  </tr>
                  <tr>
                    <td>{promoted ? `Unlearned v${promoted.version} (${promoted.strategy.replace(/_/g, " ")})` : "Unlearned: nothing promoted"}</td>
                    <td>{percent(promoted?.testAccuracy)}</td>
                    <td>
                      {percent(promoted?.targetAccuracy)} <span className="text-text-dim">{promoted ? `(${points(promoted.forgettingGap)})` : ""}</span>
                    </td>
                    <td>{fixed(promoted?.distanceRatio)}</td>
                    <CostCells value={outcome.totalCost} />
                  </tr>
                  <tr>
                    <td>Retrained reference</td>
                    <td>{percent(outcome.reference?.testAccuracy)}</td>
                    <td>{percent(refTarget)}</td>
                    <td>0.000</td>
                    <CostCells value={outcome.referenceCost} />
                  </tr>
                </Fragment>
              );
            })}
          </Table>
        )}
      </QueryView>
      <p className="mt-3 text-[12px] text-text-dim">
        Unlearned cost covers every attempt of the strategy ladder. Costs not recorded by older jobs show &ldquo;—&rdquo;. Approximate unlearning: measured,
        not proven.
      </p>
    </Panel>
  );
}
