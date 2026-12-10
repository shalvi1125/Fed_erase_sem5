"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";

import { formatBytes } from "@/components/app/outcome";
import { isActive } from "@/components/app/start-training";
import { PageHeader, Panel, QueryView, StatusPill, Table, formatDate, formatDuration, percent, shortId } from "@/components/app/ui";
import { LineChart } from "@/components/theater/charts";
import { ButtonLink } from "@/components/ui/button";
import { ArrowRight } from "@/components/ui/icons";
import { api, call, type Schemas } from "@/lib/api/client";
import { useSession } from "@/lib/hooks";
import { readTraining, totalRounds, type TrainingRound, type TrainingView } from "@/lib/training";

type Job = Schemas["JobOut"];

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function ProgressBar({ done, total }: { done: number; total: number | null }) {
  const fraction = total ? Math.min(1, done / total) : 0;
  return (
    <div
      role="progressbar"
      aria-label="Training rounds completed"
      aria-valuemin={0}
      aria-valuemax={total ?? undefined}
      aria-valuenow={done}
      className="h-2 w-full overflow-hidden rounded-full bg-text/10"
    >
      <div className="h-full rounded-full bg-[linear-gradient(90deg,#3d6bff,#6fb7ff)] transition-[width] duration-700" style={{ width: `${fraction * 100}%` }} />
    </div>
  );
}

function headline(job: Job, view: TrainingView): string {
  if (job.status === "queued") return "Queued. The job runner starts it when it is free (jobs run one at a time).";
  if (job.status === "running") {
    if (view.current === null && view.completed === 0) return "Starting: loading the dataset and splitting it across the hospitals…";
    const round = view.current ?? view.completed;
    return `Round ${round}${view.total ? ` of ${view.total}` : ""}: ${view.current === null ? "aggregated" : "hospitals are training locally"}.`;
  }
  if (job.status === "succeeded") {
    return view.version ? `Finished. Model v${view.version.version} is now the active global model.` : "Finished.";
  }
  if (job.status === "failed") return `Failed: ${job.error ?? view.error ?? "no error recorded"}`;
  return `Ended with status "${job.status}".`;
}

function StatusPanel({ job, view }: { job: Job; view: TrainingView }) {
  return (
    <Panel title="Progress" description="Read from the job's recorded events; refreshed every few seconds while it runs.">
      <div className="space-y-3">
        <p className="flex flex-wrap items-center gap-2 text-[14px]">
          <StatusPill status={job.status} /> {headline(job, view)}
        </p>
        <ProgressBar done={view.completed} total={view.total} />
        <p className="text-[12.5px] text-text-dim">
          {view.completed}
          {view.total ? ` of ${view.total}` : ""} rounds aggregated · queued {formatDate(job.created_at)} · started {formatDate(job.started_at)} · elapsed{" "}
          {formatDuration(job.started_at, job.finished_at)}
        </p>
      </div>
    </Panel>
  );
}

function ResultPanel({ job }: { job: Job }) {
  const result = job.result ?? {};
  const cost = (result.cost ?? {}) as Record<string, unknown>;
  const participants = Array.isArray(result.participants) ? result.participants.length : null;
  const excluded = Array.isArray(result.excluded) ? result.excluded.length : 0;
  const items: [string, string][] = [
    ["Model version", num(result.model_version) === null ? "—" : `v${num(result.model_version)}`],
    ["Test accuracy (measured)", percent(num(result.test_accuracy))],
    ["Rounds", String(num(result.rounds) ?? "—")],
    ["Hospitals that took part", participants === null ? "—" : String(participants)],
    ["Training time", num(cost.wall_seconds) === null ? "—" : `${num(cost.wall_seconds)!.toFixed(1)} s`],
    ["Weights sent and received", formatBytes(num(cost.bytes_communicated))],
    ["Stored for unlearning", formatBytes(num(cost.storage_bytes))],
  ];
  return (
    <Panel title="Result" description="The trained model is now the active version. Every hospital's per-round update was recorded, so a hospital can later ask for its data's influence to be removed.">
      <dl className="grid gap-x-6 gap-y-4 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
        {items.map(([label, value]) => (
          <div key={label}>
            <dt className="text-text-dim">{label}</dt>
            <dd className="mt-1 text-[18px] tracking-tight">{value}</dd>
          </div>
        ))}
      </dl>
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

function RoundsPanel({ rounds, showNames }: { rounds: TrainingRound[]; showNames: boolean }) {
  const points = rounds
    .filter((r) => r.valAccuracy !== null && r.aggregatedAt !== null)
    .map((r) => ({ label: `R${r.round}`, y: r.valAccuracy!, ts: r.aggregatedAt!, segment: 0 }));
  return (
    <Panel title="Rounds" description="One row per FedAvg round: who took part and how the averaged model scored on validation data afterwards.">
      {points.length > 0 ? (
        <div className="mb-5 max-w-[520px]">
          <LineChart
            title="Validation accuracy after each round"
            description="Global model after aggregation, on the hospitals' validation data."
            points={points}
            format={(v) => `${(v * 100).toFixed(1)}%`}
            domain={[0, 1]}
          />
        </div>
      ) : null}
      <Table label="Training rounds" head={["Round", "Hospitals taking part", "Validation accuracy", "Updates you can see", "Aggregated"]}>
        {rounds.map((r) => (
          <tr key={r.round}>
            <td>{r.round}</td>
            <td className="text-text-muted">
              {r.participants.length}
              {showNames && r.participants.length ? <span className="text-text-dim"> ({r.participants.join(", ")})</span> : null}
            </td>
            <td>{percent(r.valAccuracy)}</td>
            <td className="text-text-muted">
              {r.clients.length === 0
                ? "—"
                : r.clients
                    .map((c) => `${showNames ? `${c.clientId}: ` : ""}${c.numSamples?.toLocaleString() ?? "—"} samples, train acc. ${percent(c.trainAccuracy)}`)
                    .join(" · ")}
            </td>
            <td className="whitespace-nowrap text-text-muted">{r.aggregatedAt ? formatDate(r.aggregatedAt) : "in progress"}</td>
          </tr>
        ))}
      </Table>
    </Panel>
  );
}

function TrainingJob({ job }: { job: Job }) {
  const session = useSession();
  const role = session.status === "authenticated" ? session.user.role : "";
  const live = isActive(job);
  const events = useQuery({
    // The job's status is part of the key, so the final events load once it finishes.
    queryKey: ["jobs", job.id, "events", job.status],
    queryFn: () => call((headers) => api.GET("/jobs/{job_id}/events/history", { params: { path: { job_id: job.id } }, headers })),
    refetchInterval: live ? 3_000 : false,
  });
  const view = readTraining(events.data ?? [], totalRounds(job));
  return (
    <>
      <PageHeader
        eyebrow={`Federated training · job ${shortId(job.id)}`}
        before="Training the"
        accent="global model"
        after="."
        description="No raw images leave a hospital: each one trains locally and sends a weight update, and the platform averages them (FedAvg). Hospitals are simulated partitions of the public PathMNIST dataset."
        actions={
          <ButtonLink href="/app/jobs" variant="ghost" size="sm">
            All jobs
          </ButtonLink>
        }
      />
      <div className="space-y-5">
        <StatusPanel job={job} view={view} />
        {job.status === "succeeded" ? <ResultPanel job={job} /> : null}
        <QueryView
          query={events}
          rows={3}
          isEmpty={() => view.rounds.length === 0}
          empty={{ title: "No rounds yet", body: live ? "Rounds appear here as soon as the first one starts." : "This job recorded no training rounds." }}
        >
          {() => <RoundsPanel rounds={view.rounds} showNames={role !== "hospital_admin"} />}
        </QueryView>
      </div>
    </>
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
    refetchInterval: (query) => (query.state.data && isActive(query.state.data) ? 3_000 : false),
  });
  return (
    <QueryView query={job} isEmpty={() => false} empty={{ title: "" }} rows={4}>
      {(data) => (data.type === "unlearn" ? <UnlearnJob job={data} /> : <TrainingJob job={data} />)}
    </QueryView>
  );
}
