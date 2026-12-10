"use client";

import { useQuery } from "@tanstack/react-query";

import Link from "next/link";

import { StartTraining } from "@/components/app/start-training";
import { PageHeader, Panel, QueryView, StatusPill, Table, formatDate, percent, shortHash } from "@/components/app/ui";
import { api, call } from "@/lib/api/client";
import { useSession } from "@/lib/hooks";
import { canStartTraining } from "@/lib/roles";

export default function ModelsPage() {
  const session = useSession();
  const role = session.status === "authenticated" ? session.user.role : "";
  const versions = useQuery({ queryKey: ["models", "versions"], queryFn: () => call((headers) => api.GET("/models/versions", { headers })) });
  return (
    <>
      <PageHeader
        eyebrow="Model registry"
        before="Every version, with its"
        accent="lineage"
        after="."
        description="Training creates v0 of a lineage. Unlearning creates new versions from a parent; only a version that passes verification is promoted, and the rest stay here as rejected, with their measured accuracy."
      />
      <div className="space-y-5">
        {canStartTraining(role) ? <StartTraining title="Train a new global model" /> : null}
        <Panel title="Model versions">
          <QueryView
            query={versions}
            empty={{
              title: "No model versions yet",
              body: canStartTraining(role) ? (
                "Start federated training above. Its final model becomes the first version."
              ) : (
                <>
                  A platform admin starts federated training; its final model becomes the first version. Running jobs are listed under{" "}
                  <Link href="/app/jobs" className="text-glow-300 hover:text-glow-100">
                    Jobs
                  </Link>
                  .
                </>
              ),
            }}
          >
            {(data) => (
              <Table label="Model versions" head={["Version", "Status", "Strategy", "Parent", "Test accuracy", "Weights SHA-256", "Created"]}>
                {data.map((version) => (
                  <tr key={version.id}>
                    <td className="text-[15px]">v{version.version}</td>
                    <td>
                      <StatusPill status={version.status} />
                    </td>
                    <td>{version.strategy}</td>
                    <td className="text-text-muted">{version.parent_version === null ? "—" : `v${version.parent_version}`}</td>
                    <td>{percent(version.test_accuracy)}</td>
                    <td className="font-mono text-[12px] text-text-muted" title={version.state_sha256}>
                      {shortHash(version.state_sha256, 12)}
                    </td>
                    <td className="whitespace-nowrap text-text-muted">{formatDate(version.created_at)}</td>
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
