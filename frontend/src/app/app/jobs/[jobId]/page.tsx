"use client";

import { useQuery } from "@tanstack/react-query";
import { MotionConfig, useReducedMotion } from "framer-motion";
import { useParams } from "next/navigation";
import type { ReactNode } from "react";

import { DatasetPanel, shareColor, useDatasetPreview, useRunDataset } from "@/components/app/dataset";
import { formatBytes, formatSeconds, points } from "@/components/app/outcome";
import { isActive } from "@/components/app/start-training";
import { PageHeader, Panel, QueryView, StatusPill, Table, formatDate, formatDuration, percent, shortId } from "@/components/app/ui";
import { BarChart } from "@/components/charts/bars";
import { shortHospitalName } from "@/components/dashboards/dashboards";
import { LineChart } from "@/components/theater/charts";
import { FederationLive } from "@/components/training/federation";
import { TrainingSteps } from "@/components/training/steps";
import { ButtonLink } from "@/components/ui/button";
import { ArrowRight, Clock, Cube, Database, Gauge, Hospital, Network, Swap } from "@/components/ui/icons";
import { api, call, type Schemas } from "@/lib/api/client";
import { useSession } from "@/lib/hooks";
import {
  type TrainingStage,
  type TrainingView,
  federationFrame,
  readTraining,
  secondsLeft,
  totalRounds,
  trainingStage,
} from "@/lib/training";

type Job = Schemas["JobOut"];

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

const HEADLINE: Record<TrainingStage, string> = {
  queued: "Queued: starts when the job runner is free",
  preparing: "Getting the data ready",
  training: "Hospitals are training",
  checking: "Checking the stored updates",
  testing: "Testing the new model",
  done: "Finished",
  failed: "Failed",
};

function Tile({ icon, label, value, sub }: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-ink-900/40 p-4">
      <p className="flex items-center gap-2 text-[12px] text-text-dim">
        <span aria-hidden className="text-glow-300">
          {icon}
        </span>
        {label}
      </p>
      <p className="mt-1.5 text-[24px] leading-none tracking-tight tabular-nums">{value}</p>
      {sub ? <p className="mt-1.5 text-[11.5px] text-text-muted">{sub}</p> : null}
    </div>
  );
}

/** Rounds done as a ring. */
function RoundRing({ done, total }: { done: number; total: number | null }) {
  const fraction = total ? Math.min(1, done / total) : 0;
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    <span className="inline-flex items-center gap-2">
      <svg width="38" height="38" viewBox="0 0 38 38" aria-hidden className="-rotate-90">
        <circle cx="19" cy="19" r={r} fill="none" strokeWidth="4" className="stroke-[rgb(244_247_255/0.08)]" />
        <circle
          cx="19"
          cy="19"
          r={r}
          fill="none"
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - fraction)}
          className="stroke-[var(--color-glow-300)] transition-[stroke-dashoffset] duration-700"
        />
      </svg>
      <span>
        {done}
        <span className="text-[15px] text-text-dim">/{total ?? "—"}</span>
      </span>
    </span>
  );
}

function LivePanel({ job, view, stage, label, datasetTitle }: { job: Job; view: TrainingView; stage: TrainingStage; label: (id: string) => string; datasetTitle: string | null }) {
  const still = useReducedMotion() ?? false;
  const frame = federationFrame(view, stage);
  const aggregated = view.rounds.filter((r) => r.valAccuracy !== null && r.aggregatedAt !== null);
  const latest = aggregated[aggregated.length - 1] ?? null;
  const previous = aggregated[aggregated.length - 2] ?? null;
  const left = stage === "training" ? secondsLeft(view) : null;
  return (
    <Panel
      title={HEADLINE[stage]}
      description={stage === "failed" ? `Error: ${job.error ?? view.error ?? "none recorded"}` : undefined}
      actions={<StatusPill status={job.status} />}
    >
      <div className="space-y-6">
        <TrainingSteps stage={stage} view={view} datasetTitle={datasetTitle} still={still} />
        <div className="rounded-2xl border border-line bg-ink-900/30 px-3 py-5 sm:px-6">
          <FederationLive frame={frame} total={view.total} label={label} still={still} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Tile
            icon={<Gauge size={15} />}
            label="Validation accuracy"
            value={percent(latest?.valAccuracy)}
            sub={latest ? (previous ? `${points((latest.valAccuracy ?? 0) - (previous.valAccuracy ?? 0))} since round ${previous.round}` : `after round ${latest.round}`) : "after the first round"}
          />
          <Tile icon={<Network size={15} />} label="Rounds averaged" value={<RoundRing done={view.completed} total={view.total} />} />
          <Tile
            icon={<Clock size={15} />}
            label="Time"
            value={formatDuration(job.started_at, job.finished_at)}
            sub={left !== null ? `about ${formatSeconds(left)} left (from the rounds so far)` : job.started_at ? `started ${formatDate(job.started_at)}` : "not started yet"}
          />
          <Tile
            icon={<Hospital size={15} />}
            label="Hospitals"
            value={view.dataset?.hospitals ?? (frame.nodes.length || "—")}
            sub={view.dataset ? `${view.dataset.trainSamples?.toLocaleString() ?? "—"} images, none leave their hospital` : "each keeps its images"}
          />
        </div>
      </div>
    </Panel>
  );
}

function ChartsPanel({ view, label }: { view: TrainingView; label: (id: string) => string }) {
  const series = view.rounds
    .filter((r) => r.valAccuracy !== null && r.aggregatedAt !== null)
    .map((r) => ({ label: `R${r.round}`, y: r.valAccuracy!, ts: r.aggregatedAt!, segment: 0 }));
  const lastWithUpdates = [...view.rounds].reverse().find((r) => r.clients.length > 0) ?? null;
  const order = view.clients.map((c) => c.clientId);
  if (series.length === 0 && !lastWithUpdates) return null;
  return (
    <Panel title="Accuracy as it learns" description="The averaged model on validation data after each round, and each hospital's local accuracy in the latest round.">
      <div className="grid gap-5 lg:grid-cols-[1.3fr_1fr] lg:items-start">
        {series.length > 0 ? (
          <LineChart
            title="Validation accuracy after each round"
            description="Global model after aggregation, on the hospitals' validation data."
            points={series}
            format={(v) => `${(v * 100).toFixed(1)}%`}
            domain={[0, 1]}
          />
        ) : (
          <p className="text-[13px] text-text-muted">The first point appears when round 1 is averaged.</p>
        )}
        {lastWithUpdates ? (
          <BarChart
            title={`Local accuracy · round ${lastWithUpdates.round}`}
            hint="On each hospital's own training images"
            icon={<Hospital size={16} />}
            max={1}
            bars={lastWithUpdates.clients.map((c) => ({
              key: c.clientId,
              label: label(c.clientId),
              value: c.trainAccuracy,
              display: percent(c.trainAccuracy),
              color: shareColor(Math.max(0, order.indexOf(c.clientId))),
            }))}
          />
        ) : null}
      </div>
    </Panel>
  );
}

function ResultPanel({ job, view }: { job: Job; view: TrainingView }) {
  const result = job.result ?? {};
  const cost = (result.cost ?? {}) as Record<string, unknown>;
  const excluded = Array.isArray(result.excluded) ? result.excluded.length : 0;
  const version = num(result.model_version);
  return (
    <Panel title="The new global model" description="Now the active version. Every hospital's per-round update was stored, so each one can be unlearned later.">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Tile icon={<Cube size={15} />} label="Version" value={version === null ? "—" : `v${version}`} sub="active" />
        <Tile icon={<Gauge size={15} />} label="Test accuracy" value={percent(num(result.test_accuracy))} sub={view.dataset?.testSamples ? `${view.dataset.testSamples.toLocaleString()} unseen images` : "unseen test images"} />
        <Tile icon={<Clock size={15} />} label="Training time" value={formatSeconds(num(cost.wall_seconds))} sub={`${num(result.rounds) ?? "—"} rounds`} />
        <Tile icon={<Swap size={15} />} label="Weights exchanged" value={formatBytes(num(cost.bytes_communicated))} sub="no images, only weights" />
        <Tile icon={<Database size={15} />} label="Stored for unlearning" value={formatBytes(num(cost.storage_bytes))} sub="checkpoints + updates" />
      </div>
      {excluded > 0 ? (
        <p className="mt-3 text-[12.5px] text-text-muted">
          {excluded} hospital{excluded === 1 ? " was" : "s were"} left out because their deletion was completed earlier.
        </p>
      ) : null}
      <div className="mt-5 flex flex-wrap gap-2">
        <ButtonLink href="/app/models" size="sm">
          See it in Models <ArrowRight size={14} />
        </ButtonLink>
        <ButtonLink href="/app/deletions" variant="ghost" size="sm">
          Next: deletion requests
        </ButtonLink>
      </div>
    </Panel>
  );
}

function RoundsTable({ view, label }: { view: TrainingView; label: (id: string) => string }) {
  if (view.rounds.length === 0) return null;
  return (
    <details className="rounded-2xl border border-line bg-ink-900/30 px-5 py-4 text-[13px]">
      <summary className="cursor-pointer text-text-muted hover:text-text">Round-by-round numbers</summary>
      <div className="mt-3">
        <Table label="Training rounds" head={["Round", "Hospitals", "Validation acc.", "Updates you can see", "Averaged"]}>
          {view.rounds.map((r) => (
            <tr key={r.round}>
              <td>{r.round}</td>
              <td className="text-text-muted">{r.participants.length}</td>
              <td>{percent(r.valAccuracy)}</td>
              <td className="text-text-muted">
                {r.clients.length === 0
                  ? "—"
                  : r.clients.map((c) => `${label(c.clientId)}: ${c.numSamples?.toLocaleString() ?? "—"} images, ${percent(c.trainAccuracy)}`).join(" · ")}
              </td>
              <td className="whitespace-nowrap text-text-muted">{r.aggregatedAt ? formatDate(r.aggregatedAt) : "in progress"}</td>
            </tr>
          ))}
        </Table>
      </div>
    </details>
  );
}

/** Hospital names: real names for platform roles; "Your hospital" / "Other hospital n" for a hospital admin. */
function useLabels(view: TrainingView, role: string): (clientId: string) => string {
  const hospitals = useQuery({ queryKey: ["hospitals"], queryFn: () => call((headers) => api.GET("/hospitals", { headers })), enabled: role !== "" && role !== "hospital_admin" });
  if (role === "hospital_admin") {
    const own = new Set([...view.clients.map((c) => c.clientId), ...view.rounds.flatMap((r) => r.clients.map((c) => c.clientId))]);
    const others = [...new Set(view.rounds.flatMap((r) => r.participants))].filter((id) => !own.has(id)).sort();
    return (id) => (own.has(id) ? "Your hospital" : `Other hospital ${others.indexOf(id) + 1}`);
  }
  const names = new Map((hospitals.data ?? []).map((h) => [h.slug, shortHospitalName(h.name)]));
  return (id) => names.get(id) ?? id.replace(/_/g, " ");
}

function TrainingJob({ job }: { job: Job }) {
  const session = useSession();
  const role = session.status === "authenticated" ? session.user.role : "";
  const live = isActive(job);
  const events = useQuery({
    // The job's status is part of the key, so the final events load once it finishes.
    queryKey: ["jobs", job.id, "events", job.status],
    queryFn: () => call((headers) => api.GET("/jobs/{job_id}/events/history", { params: { path: { job_id: job.id } }, headers })),
    refetchInterval: live ? 2_000 : false,
  });
  // Jobs recorded before fl.dataset existed fall back to the result or the config.
  const recorded = useRunDataset(job.id, role);
  const view = readTraining(events.data ?? [], totalRounds(job));
  const stage = trainingStage(view, job.status);
  const label = useLabels(view, role);
  const datasetName = view.dataset?.name ?? recorded;
  const preview = useDatasetPreview(datasetName);
  const datasetTitle = preview.data?.title ?? null;
  return (
    <MotionConfig reducedMotion="user">
      <PageHeader
        eyebrow={`Federated training · job ${shortId(job.id)}`}
        before="Training the"
        accent="global model"
        after="."
        description="Each hospital trains on its own images and sends back only model weights; the platform averages them (FedAvg)."
        actions={
          <ButtonLink href="/app/jobs" variant="ghost" size="sm">
            All jobs
          </ButtonLink>
        }
      />
      <QueryView query={events} rows={4} isEmpty={() => false} empty={{ title: "" }}>
        {() => (
          <div className="space-y-5">
            <LivePanel job={job} view={view} stage={stage} label={label} datasetTitle={datasetTitle} />
            {job.status === "succeeded" ? <ResultPanel job={job} view={view} /> : null}
            <ChartsPanel view={view} label={label} />
            <DatasetPanel name={datasetName} info={view.dataset} shares={view.clients} label={label} title="What the model learns from" />
            <RoundsTable view={view} label={label} />
          </div>
        )}
      </QueryView>
    </MotionConfig>
  );
}

function UnlearnJob({ job }: { job: Job }) {
  return (
    <>
      <PageHeader eyebrow={`Unlearning · job ${shortId(job.id)}`} before="Removing a hospital's" accent="influence" after="." />
      <Panel title="This is an unlearning job" description="Its steps, checks and results are shown in the Unlearning Theater.">
        <ButtonLink href={`/unlearning/${job.id}`}>
          {isActive(job) ? "Watch it live in the Theater" : "Open it in the Theater"} <ArrowRight size={15} />
        </ButtonLink>
      </Panel>
    </>
  );
}

export default function JobPage() {
  const { jobId } = useParams<{ jobId: string }>();
  const job = useQuery({
    queryKey: ["jobs", jobId],
    queryFn: () => call((headers) => api.GET("/jobs/{job_id}", { params: { path: { job_id: jobId } }, headers })),
    refetchInterval: (query) => (query.state.data && isActive(query.state.data) ? 2_000 : false),
  });
  return (
    <QueryView query={job} isEmpty={() => false} empty={{ title: "" }} rows={4}>
      {(data) => (data.type === "unlearn" ? <UnlearnJob job={data} /> : <TrainingJob job={data} />)}
    </QueryView>
  );
}
