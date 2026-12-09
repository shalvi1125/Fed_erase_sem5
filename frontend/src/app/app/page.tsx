"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { PageHeader, Panel, QueryView, StatusPill, formatDate, percent, shortHash } from "@/components/app/ui";
import { api, call } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { useSession } from "@/lib/hooks";
import { roleLabel } from "@/lib/roles";

/** `GET /models/active` answers 404 when nothing is trained yet: that's "empty", not an error. */
async function activeModel() {
  try {
    return await call((headers) => api.GET("/models/active", { headers }));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export default function OverviewPage() {
  const session = useSession();
  const user = session.status === "authenticated" ? session.user : null;
  const model = useQuery({ queryKey: ["models", "active"], queryFn: activeModel });
  const hospitals = useQuery({ queryKey: ["hospitals"], queryFn: () => call((headers) => api.GET("/hospitals", { headers })) });
  const jobs = useQuery({
    queryKey: ["jobs", { limit: 5 }],
    queryFn: () => call((headers) => api.GET("/jobs", { params: { query: { limit: 5 } }, headers })),
    refetchInterval: 15_000,
  });

  return (
    <>
      <PageHeader
        eyebrow={user ? roleLabel(user.role) : "Overview"}
        before="The federation at a"
        accent="glance"
        after="."
        description="Everything here is read from the platform database: the active global model, participating hospitals and recent jobs."
      />
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
        <Panel title="Active global model" description="The model version currently served after training and any promoted unlearning.">
          <QueryView
            query={model}
            isEmpty={(data) => data === null}
            empty={{ title: "No active model yet", body: "A platform admin starts a federated training job; its final model becomes version 1." }}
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
                    <dd className="mt-1">{data.strategy}</dd>
                  </div>
                  <div>
                    <dt className="text-text-dim">Status</dt>
                    <dd className="mt-1">
                      <StatusPill status={data.status} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-text-dim">Weights SHA-256</dt>
                    <dd className="mt-1 font-mono text-[12px]" title={data.state_sha256}>
                      {shortHash(data.state_sha256, 16)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-text-dim">Created</dt>
                    <dd className="mt-1">{formatDate(data.created_at)}</dd>
                  </div>
                </dl>
              ) : null
            }
          </QueryView>
        </Panel>
        <Panel title="Hospitals" description="Simulated sites: partitions of the public MedMNIST training split.">
          <QueryView query={hospitals} empty={{ title: "No hospitals registered", body: "A platform admin adds hospitals with the CLI or the demo bootstrap." }}>
            {(data) => (
              <ul className="divide-y divide-line/60">
                {data.map((hospital) => (
                  <li key={hospital.id} className="flex items-center justify-between py-2.5 text-[14px]">
                    <span>{hospital.name}</span>
                    <span className="font-mono text-[12px] text-text-dim">{hospital.slug}</span>
                  </li>
                ))}
              </ul>
            )}
          </QueryView>
        </Panel>
      </div>
      <div className="mt-5">
        <Panel
          title="Recent jobs"
          actions={
            <Link href="/app/jobs" className="text-[13px] text-glow-300 hover:text-glow-100">
              All jobs →
            </Link>
          }
        >
          <QueryView query={jobs} empty={{ title: "No jobs yet", body: "Training and unlearning jobs appear here as soon as they are queued." }}>
            {(data) => (
              <ul className="divide-y divide-line/60">
                {data.map((job) => (
                  <li key={job.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[13px]">
                    <span className="flex items-center gap-3">
                      <StatusPill status={job.status} />
                      <span>{job.type === "fl_training" ? "Federated training" : job.type === "unlearn" ? "Unlearning" : job.type}</span>
                    </span>
                    <span className="text-text-dim">{formatDate(job.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </QueryView>
        </Panel>
      </div>
    </>
  );
}
