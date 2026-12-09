"use client";

import { useQuery } from "@tanstack/react-query";

import { api, type Schemas } from "@/lib/api/client";
import { networkError } from "@/lib/api/errors";

type Health = Schemas["HealthResponse"];

export type HealthView =
  | { kind: "checking" }
  | { kind: "operational"; version: string }
  | { kind: "degraded"; version: string; failing: string[] }
  | { kind: "unreachable" };

/** Fetch `GET /health`. 200 and 503 both carry a HealthResponse body. */
export async function fetchHealth(): Promise<Health> {
  let outcome;
  try {
    outcome = await api.GET("/health", { cache: "no-store" });
  } catch {
    throw networkError();
  }
  const body = outcome.data ?? outcome.error;
  if (!body || typeof body !== "object" || !("status" in body)) throw networkError();
  return body;
}

/** Turn the query state into what the badge shows. */
export function healthView(data: Health | undefined, failed: boolean): HealthView {
  if (data === undefined) return failed ? { kind: "unreachable" } : { kind: "checking" };
  if (failed) return { kind: "unreachable" };
  if (data.status === "ok") return { kind: "operational", version: data.version };
  const failing = Object.entries(data.checks)
    .filter(([, check]) => check.status !== "ok")
    .map(([name]) => (name === "database" ? "Database" : name === "redis" ? "Redis" : name));
  return { kind: "degraded", version: data.version, failing };
}

const TONE = {
  checking: { dot: "bg-text-dim", ring: "border-line", text: "text-text-muted" },
  operational: { dot: "bg-success shadow-[0_0_10px_#5cf2b5]", ring: "border-success/30", text: "text-text" },
  degraded: { dot: "bg-warning shadow-[0_0_10px_#ffc46b]", ring: "border-warning/40", text: "text-text" },
  unreachable: { dot: "bg-danger shadow-[0_0_10px_#ff6b86]", ring: "border-danger/40", text: "text-text" },
} as const;

/** Live API status pill, polled every 30 s from the real `/health` endpoint. */
export function HealthBadge({ compact = false }: { compact?: boolean }) {
  const query = useQuery({
    queryKey: ["health"],
    queryFn: fetchHealth,
    refetchInterval: 30_000,
    retry: false,
  });
  const view = healthView(query.data, query.isError);
  const tone = TONE[view.kind];
  const label =
    view.kind === "checking"
      ? "Checking API status…"
      : view.kind === "operational"
        ? "All systems operational"
        : view.kind === "degraded"
          ? `Degraded: ${view.failing.join(", ") || "a dependency"} unavailable`
          : "API unreachable";
  const updated = query.dataUpdatedAt ? new Date(query.dataUpdatedAt).toLocaleTimeString() : null;

  return (
    <span
      role="status"
      aria-live="polite"
      title={updated ? `Last checked ${updated}` : undefined}
      className={`inline-flex items-center gap-2 rounded-full border bg-ink-900/70 px-3 py-1.5 text-[12.5px] backdrop-blur-md ${tone.ring} ${tone.text}`}
    >
      <span aria-hidden className={`h-2 w-2 rounded-full ${tone.dot} ${view.kind === "checking" ? "animate-pulse" : ""}`} />
      {label}
      {!compact && (view.kind === "operational" || view.kind === "degraded") ? (
        <span className="text-text-dim">· API v{view.version}</span>
      ) : null}
    </span>
  );
}
