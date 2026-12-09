"use client";

import { useInfiniteQuery, useMutation } from "@tanstack/react-query";

import { PageHeader, Panel, QueryView, Table, formatDate, shortHash, shortId } from "@/components/app/ui";
import { Button } from "@/components/ui/button";
import { Alert, Check, Shield } from "@/components/ui/icons";
import { api, call } from "@/lib/api/client";
import { describeError } from "@/lib/api/errors";
import { useSession } from "@/lib/hooks";
import { canVerifyAudit, roleLabel } from "@/lib/roles";

const PAGE = 100;

function VerifyChain() {
  const verify = useMutation({ mutationFn: () => call((headers) => api.GET("/audit/verify", { headers })) });
  return (
    <div className="flex flex-col items-end gap-2">
      <Button variant="ghost" onClick={() => verify.mutate()} disabled={verify.isPending}>
        <Shield size={15} /> {verify.isPending ? "Verifying…" : "Verify hash chain"}
      </Button>
      {verify.data ? (
        verify.data.ok ? (
          <p role="status" className="flex items-center gap-1.5 text-[12.5px] text-success">
            <Check size={14} /> Chain intact: {verify.data.checked.toLocaleString()} entries checked · head {shortHash(verify.data.head_hash, 12)}
          </p>
        ) : (
          <p role="alert" className="max-w-[48ch] text-right text-[12.5px] text-danger">
            Chain broken after {verify.data.checked.toLocaleString()} entries:{" "}
            {verify.data.first_broken ? JSON.stringify(verify.data.first_broken) : "unknown entry"}
          </p>
        )
      ) : null}
      {verify.error ? (
        <p role="alert" className="flex items-center gap-1.5 text-[12.5px] text-danger">
          <Alert size={14} /> {describeError(verify.error)}
        </p>
      ) : null}
    </div>
  );
}

export default function AuditPage() {
  const session = useSession();
  const role = session.status === "authenticated" ? session.user.role : "";
  const entries = useInfiniteQuery({
    queryKey: ["audit"],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      call((headers) => api.GET("/audit", { params: { query: { limit: PAGE, ...(pageParam ? { before_id: pageParam } : {}) } }, headers })),
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1]?.id : undefined),
  });
  const rows = entries.data?.pages.flat();

  return (
    <>
      <PageHeader
        eyebrow="Audit log"
        before="Append-only and"
        accent="hash-chained"
        after="."
        description="Each entry stores the SHA-256 of its payload and of the previous entry, so any edit or deletion breaks the chain. The database also blocks updates and deletes."
        actions={canVerifyAudit(role) ? <VerifyChain /> : null}
      />
      <Panel title="Entries" description={`Newest first. Visible to you as ${roleLabel(role)}${role === "hospital_admin" ? " (your hospital only)" : ""}.`}>
        <QueryView
          query={{ isPending: entries.isPending, isError: entries.isError, error: entries.error, data: rows, refetch: entries.refetch }}
          empty={{ title: "No audit entries yet" }}
        >
          {(data) => (
            <>
              <Table label="Audit entries" head={["#", "Time", "Action", "Actor", "Target", "Hash"]}>
                {data.map((entry) => (
                  <tr key={entry.id}>
                    <td className="text-text-dim">{entry.id}</td>
                    <td className="whitespace-nowrap text-text-muted">{formatDate(entry.ts)}</td>
                    <td className="font-mono text-[12px]">{entry.action}</td>
                    <td className="text-text-muted">{entry.actor_role ? roleLabel(entry.actor_role) : "system"}</td>
                    <td className="text-text-muted">
                      {entry.target_type ? `${entry.target_type} ${shortId(entry.target_id)}` : "—"}
                    </td>
                    <td className="font-mono text-[11.5px] text-text-dim" title={entry.hash}>
                      {shortHash(entry.hash, 10)}
                    </td>
                  </tr>
                ))}
              </Table>
              {entries.hasNextPage ? (
                <div className="mt-4 flex justify-center">
                  <Button variant="ghost" size="sm" onClick={() => void entries.fetchNextPage()} disabled={entries.isFetchingNextPage}>
                    {entries.isFetchingNextPage ? "Loading…" : "Load older entries"}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </QueryView>
      </Panel>
    </>
  );
}
