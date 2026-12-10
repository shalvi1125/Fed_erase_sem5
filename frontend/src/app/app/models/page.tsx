"use client";

import { useQuery } from "@tanstack/react-query";

import { DatasetPanel, useRunDataset } from "@/components/app/dataset";
import { StartTraining } from "@/components/app/start-training";
import { PageHeader, Panel, QueryView, StatusPill, Table, formatDate, percent, shortHash } from "@/components/app/ui";
import { VersionLineage, strategyLabel } from "@/components/dashboards/shared";
import { api, call } from "@/lib/api/client";
import { useSession } from "@/lib/hooks";
import { canStartTraining } from "@/lib/roles";

export default function ModelsPage() {
  const session = useSession();
  const role = session.status === "authenticated" ? session.user.role : "";
  const versions = useQuery({ queryKey: ["models", "versions"], queryFn: () => call((headers) => api.GET("/models/versions", { headers })) });
  const newest = versions.data?.reduce<(typeof versions.data)[number] | null>((a, b) => (a === null || b.created_at > a.created_at ? b : a), null) ?? null;
  const dataset = useRunDataset(newest?.training_job_id ?? null, role);
  return (
    <>
      <PageHeader
        eyebrow="Model registry"
        before="Every version, with its"
        accent="lineage"
        after="."
        description="Training makes v0. Each unlearning makes a new version; only verified ones go live."
      />
      <div className="space-y-5">
        {canStartTraining(role) ? <StartTraining title="Train a new global model" /> : null}
        <Panel title="Model versions" description="Bar = accuracy on the unseen test images.">
          <QueryView
            query={versions}
            empty={{
              title: "No model versions yet",
              body: canStartTraining(role) ? "Start federated training above." : "Versions appear when a platform admin's training run finishes.",
            }}
          >
            {(data) => (
              <div className="space-y-4">
                <VersionLineage versions={data} />
                <details className="text-[12.5px]">
                  <summary className="cursor-pointer text-text-dim hover:text-text-muted">Show the numbers</summary>
                  <div className="mt-2">
                    <Table label="Model versions" head={["Version", "Status", "Strategy", "Parent", "Test accuracy", "Weights SHA-256", "Created"]}>
                      {[...data]
                        .sort((a, b) => b.created_at.localeCompare(a.created_at))
                        .map((version) => (
                          <tr key={version.id}>
                            <td>v{version.version}</td>
                            <td>
                              <StatusPill status={version.status} />
                            </td>
                            <td>{strategyLabel(version.strategy)}</td>
                            <td className="text-text-muted">{version.parent_version === null ? "—" : `v${version.parent_version}`}</td>
                            <td>{percent(version.test_accuracy)}</td>
                            <td className="font-mono text-[12px] text-text-muted" title={version.state_sha256}>
                              {shortHash(version.state_sha256, 12)}
                            </td>
                            <td className="whitespace-nowrap text-text-muted">{formatDate(version.created_at)}</td>
                          </tr>
                        ))}
                    </Table>
                  </div>
                </details>
              </div>
            )}
          </QueryView>
        </Panel>
        {dataset ? <DatasetPanel name={dataset} title="What the models learn from" /> : null}
      </div>
    </>
  );
}
