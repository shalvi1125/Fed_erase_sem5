"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { PageHeader, Panel, QueryView, StatusPill, Table, formatDate, shortId } from "@/components/app/ui";
import { api, call } from "@/lib/api/client";

const JOB_LABEL: Record<string, string> = { fl_training: "Federated training", unlearn: "Unlearning" };

function duration(start: string | null, end: string | null): string {
  if (!start) return "—";
  const ms = (end ? new Date(end) : new Date()).getTime() - new Date(start).getTime();
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 90 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export default function JobsPage() {
  const jobs = useQuery({
    queryKey: ["jobs", { limit: 50 }],
    queryFn: () => call((headers) => api.GET("/jobs", { params: { query: { limit: 50 } }, headers })),
    refetchInterval: 10_000,
  });
  return (
    <>
      <PageHeader
        eyebrow="Job queue"
        before="Training and unlearning"
        accent="runs"
        after="."
        description="Jobs run one at a time on the platform's job runner. Each records its events and results; failures keep their error."
      />
      <Panel title="Jobs" description="Newest first, refreshed every 10 seconds.">
        <QueryView query={jobs} empty={{ title: "No jobs yet", body: "A platform admin queues federated training; approved deletion requests queue unlearning." }}>
          {(data) => (
            <Table label="Jobs" head={["Job", "Type", "Status", "Run", "Queued", "Duration", "Error", ""]}>
              {data.map((job) => (
                <tr key={job.id}>
                  <td className="font-mono text-[12px] text-text-muted">{shortId(job.id)}</td>
                  <td>{JOB_LABEL[job.type] ?? job.type}</td>
                  <td>
                    <StatusPill status={job.status} />
                  </td>
                  <td className="max-w-[22ch] truncate font-mono text-[11.5px] text-text-muted" title={job.run_id ?? undefined}>
                    {job.run_id ?? "—"}
                  </td>
                  <td className="whitespace-nowrap text-text-muted">{formatDate(job.created_at)}</td>
                  <td className="text-text-muted">{duration(job.started_at, job.finished_at)}</td>
                  <td className="max-w-[28ch] truncate text-danger" title={job.error ?? undefined}>
                    {job.error ?? ""}
                  </td>
                  <td className="whitespace-nowrap">
                    {job.type === "unlearn" ? (
                      <Link href={`/unlearning/${job.id}`} className="text-glow-300 hover:text-glow-100">
                        {job.status === "running" || job.status === "queued" ? "Watch live →" : "Theater →"}
                      </Link>
                    ) : null}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </QueryView>
      </Panel>
    </>
  );
}
