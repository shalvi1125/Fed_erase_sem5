"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import type { ReactNode } from "react";

import { isActive, jobHref } from "@/components/app/start-training";
import { Panel, QueryView, StatusPill, Table, formatDate, percent, shortHash, shortId } from "@/components/app/ui";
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

export function VersionsPanel({ title = "Model versions", limit = 6 }: { title?: string; limit?: number }) {
  const versions = useQuery({ queryKey: ["models", "versions"], queryFn: () => call((headers) => api.GET("/models/versions", { headers })) });
  return (
    <Panel title={title} description="Every version of the global model, newest first. Unlearning candidates are promoted only if verification passes." actions={<MoreLink href="/app/models">All versions →</MoreLink>}>
      <QueryView query={versions} empty={{ title: "No model versions yet", body: "Versions appear when federated training finishes." }}>
        {(data) => (
          <Table label="Model versions" head={["Version", "Strategy", "Status", "Test acc.", "Created"]}>
            {[...data]
              .sort((a, b) => b.version - a.version)
              .slice(0, limit)
              .map((v) => (
                <tr key={v.id}>
                  <td>v{v.version}{v.parent_version !== null ? <span className="text-text-dim"> ← v{v.parent_version}</span> : null}</td>
                  <td>{v.strategy.replace(/_/g, " ")}</td>
                  <td>
                    <StatusPill status={v.status} />
                  </td>
                  <td>{percent(v.test_accuracy)}</td>
                  <td className="whitespace-nowrap text-text-muted">{formatDate(v.created_at)}</td>
                </tr>
              ))}
          </Table>
        )}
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

export function JobsPanel({ limit = 6 }: { limit?: number }) {
  const jobs = useQuery({
    queryKey: ["jobs", { limit }],
    queryFn: () => call((headers) => api.GET("/jobs", { params: { query: { limit } }, headers })),
    refetchInterval: 15_000,
  });
  return (
    <Panel
      title="Jobs"
      description="Newest first. Training jobs open their round-by-round progress; unlearning jobs open in the Theater."
      actions={<MoreLink href="/app/jobs">All jobs →</MoreLink>}
    >
      <QueryView query={jobs} empty={{ title: "No jobs yet", body: "Queue federated training first; approved deletion requests queue unlearning." }}>
        {(data) => (
          <Table label="Recent jobs" head={["Job", "Type", "Status", "Queued"]} compact>
            {data.map((job) => (
              <tr key={job.id}>
                <td className="font-mono text-[12px] text-text-muted">{shortId(job.id)}</td>
                <td>
                  <span className="block">{JOB_LABEL[job.type] ?? job.type}</span>
                  {job.type === "unlearn" ? (
                    <TheaterLink jobId={job.id} live={isActive(job)} />
                  ) : (
                    <Link href={jobHref(job)} className="whitespace-nowrap text-glow-300 hover:text-glow-100">
                      {isActive(job) ? "Watch progress →" : "Details →"}
                    </Link>
                  )}
                </td>
                <td>
                  <StatusPill status={job.status} />
                </td>
                <td className="text-text-muted">{formatDate(job.created_at)}</td>
              </tr>
            ))}
          </Table>
        )}
      </QueryView>
    </Panel>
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
          <Table label={title} head={["#", "Time", "Action", "Actor", "Target"]}>
            {data.map((entry) => (
              <tr key={entry.id}>
                <td className="text-text-dim">{entry.id}</td>
                <td className="whitespace-nowrap text-text-muted">{formatDate(entry.ts)}</td>
                <td className="font-mono text-[12px]">{entry.action}</td>
                <td className="text-text-muted">{entry.actor_role ? roleLabel(entry.actor_role) : "system"}</td>
                <td className="text-text-muted">{entry.target_type ? `${entry.target_type} ${shortId(entry.target_id)}` : "—"}</td>
              </tr>
            ))}
          </Table>
        )}
      </QueryView>
    </Panel>
  );
}
