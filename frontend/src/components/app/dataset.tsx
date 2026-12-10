"use client";

import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";

import { Panel, QueryView } from "@/components/app/ui";
import { LegendItem } from "@/components/charts/bars";
import { Images } from "@/components/ui/icons";
import { api, call } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { ClientShare, DatasetInfo } from "@/lib/training";

/** `GET /datasets/{name}/preview`; 404 (not downloaded yet) reads as "nothing to show". */
export function useDatasetPreview(name: string | null) {
  return useQuery({
    queryKey: ["datasets", name, "preview"],
    enabled: name !== null,
    staleTime: Infinity,
    queryFn: async () => {
      try {
        return await call((headers) => api.GET("/datasets/{dataset}/preview", { params: { path: { dataset: name ?? "" } }, headers }));
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
  });
}

/**
 * The dataset a training job used: its result's `dataset` (recorded since this was
 * added), else, for platform admins, the dataset of the config it ran.
 */
export function useRunDataset(jobId: string | null, role: string): string | null {
  const job = useQuery({
    queryKey: ["jobs", jobId],
    enabled: jobId !== null,
    queryFn: () => call((headers) => api.GET("/jobs/{job_id}", { params: { path: { job_id: jobId ?? "" } }, headers })),
  });
  const recorded = job.data?.result?.dataset;
  const configs = useQuery({
    queryKey: ["training-configs"],
    queryFn: () => call((headers) => api.GET("/jobs/training/configs", { headers })),
    enabled: role === "platform_admin" && job.data !== undefined && typeof recorded !== "string",
  });
  if (typeof recorded === "string") return recorded;
  return configs.data?.find((c) => c.config === job.data?.params.config)?.dataset ?? null;
}

/** First sentence of MedMNIST's own description. */
export function firstSentence(text: string): string {
  const match = /^(.+?[.!?])(\s|$)/.exec(text.trim());
  return (match?.[1] ?? text).trim();
}

/** The validated identity palette has three hues; further hospitals fold into one neutral (labels carry identity). */
const SERIES = ["var(--color-series-1)", "var(--color-series-2)", "var(--color-series-3)"];
export const shareColor = (index: number): string => SERIES[index] ?? "var(--color-pearl)";

/**
 * Each hospital's training images as one stacked bar (identity colours with labels).
 * A hospital admin only sees its own share; the rest of the run's images (from
 * fl.dataset) show as one neutral "Other hospitals" segment.
 */
function Shares({ shares, label, runTotal }: { shares: ClientShare[]; label: (clientId: string) => string; runTotal: number | null }) {
  const known = shares.reduce((sum, s) => sum + (s.numSamples ?? 0), 0);
  if (known === 0) return null;
  const rest = runTotal !== null && runTotal > known ? runTotal - known : 0;
  const total = known + rest;
  const segments = [
    ...shares.map((s, i) => ({ key: s.clientId, name: label(s.clientId), count: s.numSamples ?? 0, color: shareColor(i), join: s.joinRound })),
    ...(rest > 0 ? [{ key: "others", name: "Other hospitals", count: rest, color: "rgb(208 223 244 / 0.35)", join: null }] : []),
  ];
  return (
    <div className="mt-4">
      <p className="mb-1.5 text-[12px] text-text-dim">How the training images are split across the hospitals</p>
      <div className="flex h-3 overflow-hidden rounded-full bg-text/[0.06]" role="img" aria-label={segments.map((s) => `${s.name} ${s.count} images`).join(", ")}>
        {segments.map((s, i) => (
          <motion.span
            key={s.key}
            className="h-full border-r-2 border-ink-900 last:border-r-0"
            style={{ background: s.color }}
            initial={{ width: 0 }}
            animate={{ width: `${(s.count / total) * 100}%` }}
            transition={{ duration: 0.8, delay: 0.2 + i * 0.1, ease: [0.16, 1, 0.3, 1] }}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {segments.map((s) => (
          <LegendItem key={s.key} color={s.color}>
            {s.name} · {s.count.toLocaleString()}
            {s.join !== null && s.join > 1 ? ` · joins round ${s.join}` : ""}
          </LegendItem>
        ))}
      </div>
    </div>
  );
}

/**
 * What the model learns from: MedMNIST's facts, example images of every class (from
 * the public test split, never a hospital's data), how big each class is in this run
 * and, when known, how the training images are split across the hospitals.
 */
export function DatasetPanel({
  name,
  info = null,
  shares = [],
  label = (id) => id,
  title = "The data",
}: {
  name: string | null;
  info?: DatasetInfo | null;
  shares?: ClientShare[];
  label?: (clientId: string) => string;
  title?: string;
}) {
  const preview = useDatasetPreview(name);
  return (
    <Panel title={title} description="Hospitals are simulated slices of this public, de-identified dataset. Examples are from its test split.">
      <QueryView
        query={preview}
        rows={3}
        isEmpty={(data) => data === null}
        empty={{ title: "Dataset not downloaded yet", body: "The first training run downloads it; examples appear here afterwards." }}
      >
        {(data) => {
          if (!data) return null;
          const counts = info?.classCounts.length === data.classes.length ? info.classCounts : data.classes.map((c) => c.train_count);
          const total = counts.reduce((a, b) => a + b, 0) || 1;
          const largest = Math.max(...counts, 1);
          const facts = [
            `${data.image_size}×${data.image_size} ${data.channels === 3 ? "colour" : "greyscale"}`,
            `${data.classes.length} classes`,
            info?.trainSamples ? `${info.trainSamples.toLocaleString()} training images in this run` : `${data.split_sizes.train?.toLocaleString() ?? "—"} training images`,
            `${(info?.testSamples ?? data.split_sizes.test ?? 0).toLocaleString()} test images`,
          ];
          return (
            <div>
              <div className="mb-4 flex flex-wrap items-start gap-3">
                <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-strong bg-ink-850/70 text-glow-300">
                  <Images size={20} />
                </span>
                <div className="min-w-0 flex-1 basis-64">
                  <p className="text-[16px] text-text">{data.title}</p>
                  <p className="line-clamp-2 text-[12.5px] text-text-muted" title={data.description}>
                    {firstSentence(data.description)}
                  </p>
                </div>
                <ul className="flex flex-wrap gap-1.5">
                  {facts.map((fact) => (
                    <li key={fact} className="rounded-full border border-line bg-text/5 px-2.5 py-0.5 text-[11.5px] text-text-muted">
                      {fact}
                    </li>
                  ))}
                </ul>
              </div>
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9">
                {data.classes.map((c, i) => {
                  const count = counts[i] ?? 0;
                  return (
                    <motion.li
                      key={c.index}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: i * 0.04, duration: 0.35 }}
                      className="rounded-xl border border-line bg-ink-900/40 p-2"
                      title={`${c.name}: ${count.toLocaleString()} training images (${((count / total) * 100).toFixed(1)}%)`}
                    >
                      <div className="grid grid-cols-3 gap-1">
                        {c.examples.slice(0, 3).map((src, k) => (
                          // Data URLs from the API (real test-split images); next/image adds nothing here.
                          // eslint-disable-next-line @next/next/no-img-element
                          <img key={k} src={src} alt="" width={28} height={28} className="aspect-square w-full rounded-[4px] [image-rendering:pixelated]" />
                        ))}
                      </div>
                      <p className="mt-1.5 line-clamp-2 min-h-[2.4em] text-[11px] leading-tight text-text capitalize">{c.name}</p>
                      <span className="mt-1 block h-1 rounded-full bg-text/[0.07]">
                        <motion.span
                          className="block h-full rounded-full bg-glow-300/80"
                          initial={{ width: 0 }}
                          animate={{ width: `${(count / largest) * 100}%` }}
                          transition={{ delay: 0.3 + i * 0.04, duration: 0.7 }}
                        />
                      </span>
                      <span className="mt-0.5 block text-[10.5px] text-text-dim tabular-nums">{((count / total) * 100).toFixed(1)}%</span>
                    </motion.li>
                  );
                })}
              </ul>
              {shares.length > 0 ? <Shares shares={shares} label={label} runTotal={info?.trainSamples ?? null} /> : null}
            </div>
          );
        }}
      </QueryView>
    </Panel>
  );
}
