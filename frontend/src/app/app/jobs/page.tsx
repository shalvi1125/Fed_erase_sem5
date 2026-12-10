"use client";

import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import Link from "next/link";

import { StartTraining, isActive, jobHref } from "@/components/app/start-training";
import { PageHeader, Panel, QueryView, StatusPill, formatDate, formatDuration, percent, shortId } from "@/components/app/ui";
import { JOB_LABEL } from "@/components/dashboards/shared";
import { ArrowRight, Clock, FileMinus, Gauge, Network } from "@/components/ui/icons";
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
        description="One job runs at a time. Open one to watch it."
      />
      <div className="space-y-5">
        {canStartTraining(role) ? <StartTraining /> : null}
        <Panel title="Jobs" description="Newest first · refreshes every 10 s.">
          <QueryView
            query={jobs}
            empty={{
              title: "No jobs yet",
              body: canStartTraining(role) ? "Start federated training above." : "Training and approved deletions show up here.",
            }}
          >
            {(data) => (
              <ul className="space-y-2">
                {data.map((job, i) => {
                  const training = job.type === "fl_training";
                  const accuracy = typeof job.result?.test_accuracy === "number" ? job.result.test_accuracy : null;
                  const live = isActive(job);
                  return (
                    <motion.li
                      key={job.id}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: Math.min(i, 10) * 0.04 }}
                    >
                      <Link
                        href={jobHref(job)}
                        className="group flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-line bg-ink-900/40 px-4 py-3 transition-colors hover:border-glow-300/50"
                      >
                        <span
                          aria-hidden
                          className={`flex h-10 w-10 items-center justify-center rounded-xl border ${live ? "border-glow-300/70 bg-blue-700/25 text-glow-100" : "border-line-strong text-glow-300"}`}
                        >
                          {training ? <Network size={19} /> : <FileMinus size={19} />}
                        </span>
                        <span className="min-w-[12rem] flex-1">
                          <span className="block text-[14px] text-text">
                            {JOB_LABEL[job.type] ?? job.type} <span className="font-mono text-[11.5px] text-text-dim">{shortId(job.id)}</span>
                          </span>
                          <span className="text-[11.5px] text-text-dim">{formatDate(job.created_at)}</span>
                        </span>
                        <StatusPill status={job.status} />
                        <span className="flex w-24 items-center gap-1.5 text-[12.5px] text-text-muted" title="Run time">
                          <Clock size={13} aria-hidden /> {formatDuration(job.started_at, job.finished_at)}
                        </span>
                        <span className="flex w-24 items-center gap-1.5 text-[12.5px] text-text-muted" title="Test accuracy of the model it produced">
                          {accuracy !== null ? (
                            <>
                              <Gauge size={13} aria-hidden /> {percent(accuracy)}
                            </>
                          ) : null}
                        </span>
                        <span className="flex items-center gap-1 text-[13px] whitespace-nowrap text-glow-300 group-hover:text-glow-100">
                          {live ? "Watch" : training ? "Details" : "Theater"} <ArrowRight size={13} />
                        </span>
                        {job.error ? (
                          <span className="w-full truncate pl-14 text-[12px] text-danger" title={job.error}>
                            {job.error}
                          </span>
                        ) : null}
                      </Link>
                    </motion.li>
                  );
                })}
              </ul>
            )}
          </QueryView>
        </Panel>
      </div>
    </>
  );
}
