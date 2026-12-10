"use client";

import type { ReactNode } from "react";

import { Eyebrow, GlassCard, Headline } from "@/components/ui/glass";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";

export function PageHeader({
  eyebrow,
  before,
  accent,
  after = "",
  description,
  actions,
}: {
  eyebrow: string;
  before: string;
  accent: string;
  after?: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-8 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
      <div>
        <Eyebrow>{eyebrow}</Eyebrow>
        <Headline as="h1" before={before} accent={accent} after={after} className="mt-4 text-[clamp(30px,3.4vw,44px)]" />
        {description ? <p className="mt-3 max-w-[64ch] text-[14px] leading-relaxed text-text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 gap-2">{actions}</div> : null}
    </header>
  );
}

export function Panel({ title, description, actions, children }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <GlassCard className="p-5 md:p-6">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[17px] tracking-tight">{title}</h2>
          {description ? <p className="mt-1 text-[13px] text-text-muted">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </GlassCard>
  );
}

/**
 * Loading / error / empty / data for one query. `isEmpty` decides the empty state;
 * a 404 can be treated as empty via `notFoundIsEmpty` (e.g. "no active model").
 */
/** The parts of a TanStack query result that QueryView needs. */
export interface QueryLike<T> {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data: T | undefined;
  refetch: () => unknown;
}

export function QueryView<T>({
  query,
  isEmpty = (data) => Array.isArray(data) && data.length === 0,
  empty,
  rows = 3,
  children,
}: {
  query: QueryLike<T>;
  isEmpty?: (data: T) => boolean;
  empty: { title: string; body?: ReactNode };
  rows?: number;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <LoadingState rows={rows} />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const data = query.data as T;
  if (isEmpty(data)) return <EmptyState title={empty.title}>{empty.body}</EmptyState>;
  return <>{children(data)}</>;
}

const TONES: Record<string, string> = {
  ok: "border-success/35 bg-success/10 text-success",
  warn: "border-warning/35 bg-warning/10 text-warning",
  bad: "border-danger/35 bg-danger/10 text-danger",
  info: "border-glow-300/35 bg-blue-700/15 text-glow-100",
  muted: "border-line bg-text/5 text-text-muted",
};

const STATUS_TONE: Record<string, keyof typeof TONES> = {
  succeeded: "ok",
  passed: "ok",
  accepted: "ok",
  open: "info",
  new: "warn",
  invited: "info",
  expired: "muted",
  completed: "ok",
  active: "ok",
  approved: "info",
  running: "info",
  queued: "muted",
  draft: "muted",
  submitted: "warn",
  rejected: "bad",
  failed: "bad",
  superseded: "muted",
  erased: "ok",
  stored: "info",
};

export function StatusPill({ status }: { status: string }) {
  const tone = TONES[STATUS_TONE[status] ?? "muted"];
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11.5px] capitalize ${tone}`}>{status.replace(/_/g, " ")}</span>;
}

/** A data table; `compact` drops the minimum width for half-width panels (cells wrap instead of scrolling). */
export function Table({ head, children, label, compact = false }: { head: string[]; children: ReactNode; label: string; compact?: boolean }) {
  return (
    <div className="-mx-1 overflow-x-auto">
      <table className={`w-full ${compact ? "" : "min-w-[560px]"} border-separate border-spacing-0 text-left text-[13px]`} aria-label={label}>
        <thead>
          <tr>
            {head.map((cell) => (
              <th key={cell} scope="col" className="border-b border-line px-3 py-2 font-normal whitespace-nowrap text-text-dim">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&_td]:border-b [&_td]:border-line/60 [&_td]:px-3 [&_td]:py-2.5 [&_tr:last-child_td]:border-b-0">{children}</tbody>
      </table>
    </div>
  );
}

export const formatDate = (value: string | null | undefined): string =>
  value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";

export const shortHash = (value: string | null | undefined, length = 10): string => (value ? `${value.slice(0, length)}…` : "—");

export const shortId = (value: string | null | undefined): string => (value ? value.slice(0, 8) : "—");

export function formatNumber(value: unknown, digits = 3): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.abs(value) >= 1000 ? value.toLocaleString(undefined, { maximumFractionDigits: 0 }) : value.toFixed(digits).replace(/\.?0+$/, "") || "0";
  }
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (value === null || value === undefined) return "—";
  return String(value);
}

export const percent = (value: number | null | undefined): string =>
  typeof value === "number" ? `${(value * 100).toFixed(1)}%` : "—";

/** Elapsed time between two timestamps (until `now` while still running). */
export function formatDuration(start: string | null | undefined, end: string | null | undefined, now = Date.now()): string {
  if (!start) return "—";
  const ms = (end ? new Date(end).getTime() : now) - new Date(start).getTime();
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 90 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
