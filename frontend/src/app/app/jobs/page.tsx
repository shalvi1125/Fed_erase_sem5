"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { StartTraining, isActive, jobHref } from "@/components/app/start-training";
import { PageHeader, Panel, QueryView, StatusPill, Table, formatDate, formatDuration, shortId } from "@/components/app/ui";
import { JOB_LABEL } from "@/components/dashboards/shared";
import { api, call } from "@/lib/api/client";
import { useSession } from "@/lib/hooks";
import { canStartTraining } from "@/lib/roles";

export default function JobsPage() {
  const session = useSession();
  const role = session.status === "authenticated" ? session.user.role : "";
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
        description="Jobs run one at a time on the platform's job runner. Open a training job to follow it round by round; unlearning jobs open in the Theater."
      />
      <div className="space-y-5">
        {canStartTraining(role) ? <StartTraining /> : null}
        <Panel title="Jobs" description="Newest first, refreshed every 10 seconds.">
          <QueryView
            query={jobs}
            empty={{
              title: "No jobs yet",
              body: canStartTraining(role)
                ? "Start federated training above. Approved deletion requests queue unlearning jobs."
                : "A platform admin starts federated training; approved deletion requests queue unlearning jobs.",
            }}
          >
            {(data) => (
              <Table label="Jobs" head={["Job", "Type", "Status", "Run", "Queued", "Duration", "Error", ""]}>
                {data.map((job) => (
                  <tr key={job.id}>
                    <td className="font-mono text-[12px]">
                      <Link href={jobHref(job)} className="text-text-muted hover:text-glow-100">
                        {shortId(job.id)}
                      </Link>
                    </td>
                    <td>{JOB_LABEL[job.type] ?? job.type}</td>
                    <td>
                      <StatusPill status={job.status} />
                    </td>
                    <td className="max-w-[22ch] truncate font-mono text-[11.5px] text-text-muted" title={job.run_id ?? undefined}>
                      {job.run_id ?? "—"}
                    </td>
                    <td className="whitespace-nowrap text-text-muted">{formatDate(job.created_at)}</td>
                    <td className="text-text-muted">{formatDuration(job.started_at, job.finished_at)}</td>
                    <td className="max-w-[28ch] truncate text-danger" title={job.error ?? undefined}>
                      {job.error ?? ""}
                    </td>
                    <td className="whitespace-nowrap">
                      <Link href={jobHref(job)} className="text-glow-300 hover:text-glow-100">
                        {job.type === "unlearn"
                          ? isActive(job)
                            ? "Watch live →"
                            : "Theater →"
                          : isActive(job)
                            ? "Watch progress →"
                            : "Details →"}
                      </Link>
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </QueryView>
        </Panel>
      </div>
    </>
  );
}
