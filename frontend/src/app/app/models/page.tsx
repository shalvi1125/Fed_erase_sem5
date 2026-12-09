"use client";

import { useQuery } from "@tanstack/react-query";

import { PageHeader, Panel, QueryView, StatusPill, Table, formatDate, percent, shortHash } from "@/components/app/ui";
import { api, call } from "@/lib/api/client";

export default function ModelsPage() {
  const versions = useQuery({ queryKey: ["models", "versions"], queryFn: () => call((headers) => api.GET("/models/versions", { headers })) });
  return (
    <>
      <PageHeader
        eyebrow="Model registry"
        before="Every version, with its"
        accent="lineage"
        after="."
        description="Unlearning creates new versions from a parent. Only a version that passes verification is promoted; the rest stay here as rejected, with their measured accuracy."
      />
      <Panel title="Model versions">
        <QueryView query={versions} empty={{ title: "No model versions yet", body: "Versions appear after the first federated training job finishes." }}>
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
    </>
  );
}
