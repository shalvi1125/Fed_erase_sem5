"use client";

import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import Link from "next/link";
import type { ReactNode } from "react";

import { Panel, QueryView, StatusPill, Table, formatDate, percent, shortHash, shortId } from "@/components/app/ui";
import { actionIcon, actionLabel } from "@/components/app/audit-chain";
import { Cube } from "@/components/ui/icons";
import { api, call, type Schemas } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { roleLabel } from "@/lib/roles";

export const JOB_LABEL: Record<string, string> = { fl_training: "Federated training", unlearn: "Unlearning" };

export function MoreLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="text-[13px] whitespace-nowrap text-glow-300 hover:text-glow-100">
      {children}
    </Link>
  );
}

/** `GET /models/active` answers 404 when nothing is trained yet: that's "empty", not an error. */
export async function activeModel() {
  try {
    return await call((headers) => api.GET("/models/active", { headers }));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export function ActiveModelPanel() {
  const model = useQuery({ queryKey: ["models", "active"], queryFn: activeModel, refetchInterval: 30_000 });
  return (
    <Panel title="Active global model" description="The version served after training and any promoted unlearning.">
      <QueryView
        query={model}
        isEmpty={(data) => data === null}
        empty={{ title: "No active model yet", body: "A platform admin starts federated training; its final model becomes the first version." }}
      >
        {(data) =>
          data ? (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-[13px]">
              <div>
                <dt className="text-text-dim">Version</dt>
                <dd className="mt-1 text-[28px] leading-none tracking-tight">v{data.version}</dd>
              </div>
              <div>
                <dt className="text-text-dim">Test accuracy (measured)</dt>
                <dd className="mt-1 text-[28px] leading-none tracking-tight">{percent(data.test_accuracy)}</dd>
              </div>
              <div>
                <dt className="text-text-dim">Strategy</dt>
                <dd className="mt-1">{data.strategy.replace(/_/g, " ")}</dd>
              </div>
              <div>
                <dt className="text-text-dim">Weights SHA-256</dt>
                <dd className="mt-1 font-mono text-[12px]" title={data.state_sha256}>
                  {shortHash(data.state_sha256, 16)}
                </dd>
              </div>
            </dl>
          ) : null
        }
      </QueryView>
    </Panel>
  );
}

const STRATEGY_LABEL: Record<string, string> = { fedavg: "FedAvg training", fed_erase: "FedErase", retrain: "Retrain", rollback: "Rollback", subtraction: "Subtraction" };
export const strategyLabel = (strategy: string): string => STRATEGY_LABEL[strategy] ?? strategy.replace(/_/g, " ");

/**
 * Model versions as cards in version order: accuracy bar, status, and the parent it
 * was derived from. The active version glows; rejected candidates stay visible.
 */
export function VersionLineage({ versions }: { versions: Schemas["ModelVersionOut"][] }) {
  const sorted = [...versions].sort((a, b) => a.version - b.version);
  return (
    <ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {sorted.map((v, i) => {
        const active = v.status === "active";
        return (
          <motion.li
            key={v.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, delay: i * 0.08 }}
            className={`relative rounded-2xl border p-4 ${
              active ? "border-success/45 bg-success/[0.05] shadow-[0_0_26px_rgb(92_242_181/0.12)]" : v.status === "rejected" ? "border-line bg-ink-900/30 opacity-80" : "border-line bg-ink-900/45"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="flex items-center gap-2">
                <span aria-hidden className={`flex h-9 w-9 items-center justify-center rounded-xl border ${active ? "border-success/50 text-success" : "border-line-strong text-glow-300"}`}>
                  <Cube size={18} />
                </span>
                <span>
                  <span className="block text-[20px] leading-none tracking-tight">v{v.version}</span>
                  <span className="text-[11.5px] text-text-dim">{strategyLabel(v.strategy)}</span>
                </span>
              </span>
              <StatusPill status={v.status} />
            </div>
            <div className="mt-4 flex items-center gap-2" title={`Test accuracy ${percent(v.test_accuracy)}`}>
              <span className="relative h-2 flex-1 rounded-full bg-text/[0.07]">
                {v.test_accuracy !== null ? (
                  <motion.span
                    className={`absolute inset-y-0 left-0 rounded-full ${active ? "bg-success/80" : "bg-glow-300/70"}`}
                    initial={{ width: 0 }}
                    animate={{ width: `${v.test_accuracy * 100}%` }}
                    transition={{ duration: 0.8, delay: 0.2 + i * 0.08, ease: [0.16, 1, 0.3, 1] }}
                  />
                ) : null}
              </span>
              <span className="text-[13px] tabular-nums">{percent(v.test_accuracy)}</span>
            </div>
            <p className="mt-2 flex items-center justify-between text-[11.5px] text-text-dim">
              <span>{v.parent_version !== null ? `from v${v.parent_version}` : "trained by FedAvg"}</span>
              <span>{formatDate(v.created_at)}</span>
            </p>
          </motion.li>
        );
      })}
    </ol>
  );
}

export function VersionsPanel({ title = "Model versions", limit = 8 }: { title?: string; limit?: number }) {
  const versions = useQuery({ queryKey: ["models", "versions"], queryFn: () => call((headers) => api.GET("/models/versions", { headers })) });
  return (
    <Panel title={title} description="Test accuracy of every version. Only verified versions become active." actions={<MoreLink href="/app/models">All versions →</MoreLink>}>
      <QueryView query={versions} empty={{ title: "No model versions yet", body: "Versions appear when federated training finishes." }}>
        {(data) => <VersionLineage versions={[...data].sort((a, b) => b.version - a.version).slice(0, limit)} />}
      </QueryView>
    </Panel>
  );
}

export function TheaterLink({ jobId, live }: { jobId: string; live: boolean }) {
  return (
    <Link href={`/unlearning/${jobId}`} className="whitespace-nowrap text-glow-300 hover:text-glow-100">
      {live ? "Watch live →" : "Theater →"}
    </Link>
  );
}

export function DeletionsTable({ requests, hospitals }: { requests: Schemas["DeletionOut"][]; hospitals?: Map<string, string> }) {
  return (
    <Table label="Deletion requests" head={[...(hospitals ? ["Hospital"] : []), "Request", "Status", "Submitted", "Decided", ""]}>
      {requests.map((r) => (
        <tr key={r.id}>
          {hospitals ? <td>{hospitals.get(r.hospital_id) ?? shortId(r.hospital_id)}</td> : null}
          <td className="max-w-[30ch]">
            <span className="font-mono text-[12px] text-text-dim">#{shortId(r.id)}</span> <span className="line-clamp-1 text-text-muted">{r.reason}</span>
          </td>
          <td>
            <StatusPill status={r.status} />
          </td>
          <td className="whitespace-nowrap text-text-muted">{formatDate(r.submitted_at)}</td>
          <td className="whitespace-nowrap text-text-muted">{formatDate(r.decided_at)}</td>
          <td>{r.unlearn_job_id ? <TheaterLink jobId={r.unlearn_job_id} live={r.status === "approved"} /> : null}</td>
        </tr>
      ))}
    </Table>
  );
}

export function RecentAuditPanel({ title, description, limit = 8 }: { title: string; description: string; limit?: number }) {
  const audit = useQuery({
    queryKey: ["audit", "recent", limit],
    queryFn: () => call((headers) => api.GET("/audit", { params: { query: { limit } }, headers })),
    refetchInterval: 30_000,
  });
  return (
    <Panel title={title} description={description} actions={<MoreLink href="/app/audit">Full log →</MoreLink>}>
      <QueryView query={audit} empty={{ title: "No audit entries yet", body: "Sign-ins, invitations, jobs and deletions are recorded here as they happen." }}>
        {(data) => (
          <ol className="relative space-y-1 before:absolute before:top-3 before:bottom-3 before:left-[15px] before:w-px before:bg-line" aria-label={title}>
            {data.map((entry) => (
              <li key={entry.id} className="relative flex items-center gap-3 py-1.5 text-[12.5px]">
                <span aria-hidden className="relative flex h-[31px] w-[31px] shrink-0 items-center justify-center rounded-full border border-line-strong bg-ink-900 text-glow-300">
                  {actionIcon(entry.action)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-text capitalize" title={entry.action}>
                    {actionLabel(entry.action)}
                  </span>
                  <span className="text-[11.5px] text-text-dim">
                    {entry.actor_role ? roleLabel(entry.actor_role) : "system"}
                    {entry.target_type ? ` · ${entry.target_type} ${shortId(entry.target_id)}` : ""}
                  </span>
                </span>
                <span className="text-[11.5px] whitespace-nowrap text-text-dim">
                  #{entry.id} · {formatDate(entry.ts)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </QueryView>
    </Panel>
  );
}
