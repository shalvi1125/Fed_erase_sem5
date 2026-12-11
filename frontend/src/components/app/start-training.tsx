"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { RejoinHospital } from "@/components/app/rejoin-hospital";
import { Panel, QueryView, StatusPill } from "@/components/app/ui";
import { Button, ButtonLink } from "@/components/ui/button";
import { Alert, ArrowRight, Cube, Hospital, Images, Network, Sigma } from "@/components/ui/icons";
import { api, call, type Schemas } from "@/lib/api/client";
import { describeError } from "@/lib/api/errors";

export const ACTIVE_STATUSES = ["queued", "running"];
export const isActive = (job: { status: string }): boolean => ACTIVE_STATUSES.includes(job.status);

/** Where to follow a job: training jobs have a progress page, unlearning jobs the Theater. */
export const jobHref = (job: { id: string; type: string }): string => (job.type === "unlearn" ? `/unlearning/${job.id}` : `/app/jobs/${job.id}`);

const SELECT =
  "w-full rounded-2xl border border-line bg-ink-900/55 px-4 py-3 text-[15px] text-text outline-none focus:border-glow-300/70";

const DATASET_LABEL: Record<string, string> = { pathmnist: "PathMNIST" };

/** The run at a glance: data -> hospitals -> rounds -> one global model. */
function Facts({ config }: { config: Schemas["TrainingConfigOut"] }) {
  const items = [
    { icon: <Images size={16} />, value: DATASET_LABEL[config.dataset] ?? config.dataset, label: "public dataset" },
    { icon: <Hospital size={16} />, value: `${config.hospitals}`, label: "hospitals" },
    { icon: <Network size={16} />, value: `${config.rounds}`, label: "rounds" },
    { icon: <Sigma size={16} />, value: "1", label: "global model" },
  ];
  return (
    <ol className="flex flex-wrap items-center gap-x-1 gap-y-2" aria-label="Run at a glance">
      {items.map((item, i) => (
        <li key={item.label} className="flex items-center gap-1">
          <span className="flex items-center gap-2 rounded-xl border border-line bg-ink-900/45 px-3 py-2">
            <span aria-hidden className="text-glow-300">
              {item.icon}
            </span>
            <span className="text-[15px] leading-none">{item.value}</span>
            <span className="text-[11.5px] text-text-dim">{item.label}</span>
          </span>
          {i < items.length - 1 ? (
            <ArrowRight size={14} className="text-text-dim" aria-hidden />
          ) : null}
        </li>
      ))}
      <li className="ml-2 text-[11.5px] text-text-dim" title={config.config}>
        seed {config.seed}
      </li>
    </ol>
  );
}

/**
 * Platform admin: queue a federated training run on one of the configs the API
 * accepts, then follow it on its progress page. Only one training job at a time.
 */
/** Who the next run trains on: hospitals whose data was unlearned are left out until they rejoin. */
function Participants() {
  const hospitals = useQuery({ queryKey: ["hospitals"], queryFn: () => call((headers) => api.GET("/hospitals", { headers })) });
  if (!hospitals.data) return null;
  const left = hospitals.data.filter((h) => h.withdrawn);
  const taking = hospitals.data.filter((h) => !h.withdrawn);
  return (
    <div className="space-y-2 rounded-xl border border-line bg-ink-900/40 p-3" data-participants>
      <p className="flex flex-wrap items-center gap-2 text-[13px]">
        <Hospital size={14} /> <span className="text-text-muted">Trains on:</span>
        <span className="text-text">{taking.map((h) => h.name.replace(/ \(.*\)$/, "")).join(", ") || "no hospital"}</span>
      </p>
      {left.map((h) => (
        <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <span className="text-text-muted">
            <span className="text-text">{h.name.replace(/ \(.*\)$/, "")}</span> is left out: its data was unlearned.
          </span>
          <RejoinHospital hospitalId={h.id} />
        </div>
      ))}
    </div>
  );
}

export function StartTraining({ title = "Train the global model" }: { title?: string }) {
  const router = useRouter();
  const client = useQueryClient();
  const configs = useQuery({ queryKey: ["training-configs"], queryFn: () => call((headers) => api.GET("/jobs/training/configs", { headers })) });
  const jobs = useQuery({
    queryKey: ["jobs", { limit: 20 }],
    queryFn: () => call((headers) => api.GET("/jobs", { params: { query: { limit: 20 } }, headers })),
    refetchInterval: 10_000,
  });
  const [chosen, setChosen] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: (config: string) => call((headers) => api.POST("/jobs/training", { body: { config }, headers })),
    onSuccess: (job) => {
      void client.invalidateQueries({ queryKey: ["jobs"] });
      router.push(`/app/jobs/${job.id}`);
    },
  });
  const active = jobs.data?.find(isActive);

  return (
    <Panel
      title={title}
      description="Hospitals train on their own images and share only weights. Every update is kept so it can be unlearned later."
    >
      <QueryView
        query={configs}
        rows={2}
        empty={{
          title: "No trainable config found",
          body: "Training needs a kind: fedavg config with an unlearning section directly under experiments/configs.",
        }}
      >
        {(data) => {
          const config = data.find((c) => c.config === chosen) ?? data[0]!;
          if (active) {
            const training = active.type === "fl_training";
            return (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-ink-900/40 p-4 text-[13px]">
                <p className="flex items-center gap-2">
                  <StatusPill status={active.status} />
                  {training
                    ? "Federated training is under way. Only one training job runs at a time."
                    : "An unlearning job is under way. Training can start once it finishes."}
                </p>
                <ButtonLink href={jobHref(active)} size="sm">
                  {training ? "Watch training progress" : "Watch the unlearning"} <ArrowRight size={14} />
                </ButtonLink>
              </div>
            );
          }
          return (
            <form
              noValidate
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                start.mutate(config.config);
              }}
            >
              {data.length > 1 ? (
                <div>
                  <label htmlFor="training-config" className="mb-1.5 block text-[13px] text-text-muted">
                    Experiment config
                  </label>
                  <select id="training-config" className={SELECT} value={config.config} onChange={(event) => setChosen(event.target.value)}>
                    {data.map((c) => (
                      <option key={c.config} value={c.config}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <p className="text-[14px] text-text">{config.name}</p>
              )}
              <Facts config={config} />
              <Participants />
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button type="submit" disabled={start.isPending || jobs.isPending}>
                  <Cube size={15} /> {start.isPending ? "Starting…" : "Start federated training"}
                </Button>
                <span className="text-[12px] text-text-dim">Runs in the background; you can watch every round live.</span>
              </div>
              {start.error ? (
                <p role="alert" className="flex items-center gap-2 text-[13px] text-danger">
                  <Alert size={14} /> {describeError(start.error)}
                </p>
              ) : null}
            </form>
          );
        }}
      </QueryView>
    </Panel>
  );
}
