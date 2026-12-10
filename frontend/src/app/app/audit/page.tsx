"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { AuditWhy, ChainStrip, actionIcon } from "@/components/app/audit-chain";
import { VerifyChain } from "@/components/app/audit-verify";
import { PageHeader, Panel, QueryView, Table, formatDate, shortHash, shortId } from "@/components/app/ui";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/states";
import { api, call } from "@/lib/api/client";
import { useSession } from "@/lib/hooks";
import { canVerifyAudit, roleLabel } from "@/lib/roles";

const PAGE = 100;
/** The API accepts at most this many target ids per query. */
const MAX_TARGETS = 20;

function AuditEntries() {
  const session = useSession();
  const role = session.status === "authenticated" ? session.user.role : "";
  const params = useSearchParams();
  const targets = params.getAll("target").filter(Boolean).slice(0, MAX_TARGETS);
  const entries = useInfiniteQuery({
    queryKey: ["audit", targets],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      call((headers) =>
        api.GET("/audit", {
          params: { query: { limit: PAGE, ...(pageParam ? { before_id: pageParam } : {}), ...(targets.length ? { target_id: targets } : {}) } },
          headers,
        }),
      ),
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
        description="A permanent record of every important action. Nobody can quietly change it."
      />
      <div className="mb-5">
        <Panel
          title="Why it matters"
          description="Each block below is a real entry; its hash covers the block before it."
          actions={canVerifyAudit(role) ? <VerifyChain /> : null}
        >
          <div className="space-y-5">
            <AuditWhy />
            {rows && rows.length > 0 ? <ChainStrip entries={rows} /> : null}
          </div>
        </Panel>
      </div>
      <Panel
        title="Entries"
        description={`Newest first · ${roleLabel(role)}${role === "hospital_admin" ? " · your hospital only" : ""}`}
        actions={
          targets.length ? (
            <span className="flex items-center gap-2 text-[12.5px] text-text-muted">
              Filtered to {targets.length} record{targets.length === 1 ? "" : "s"}
              <Link href="/app/audit" className="text-glow-300 hover:text-glow-100">
                Show all
              </Link>
            </span>
          ) : null
        }
      >
        <QueryView
          query={{ isPending: entries.isPending, isError: entries.isError, error: entries.error, data: rows, refetch: entries.refetch }}
          empty={{
            title: targets.length ? "No entries for these records" : "No audit entries yet",
            body: targets.length ? "Nothing you can see was recorded for them." : "Sign-ins, invitations, jobs and deletions are recorded here as they happen.",
          }}
        >
          {(data) => (
            <>
              <Table label="Audit entries" head={["#", "Time", "Action", "Actor", "Target", "Hash"]}>
                {data.map((entry) => (
                  <tr key={entry.id}>
                    <td className="text-text-dim">{entry.id}</td>
                    <td className="whitespace-nowrap text-text-muted">{formatDate(entry.ts)}</td>
                    <td className="font-mono text-[12px]">
                      <span className="flex items-center gap-2">
                        <span aria-hidden className="text-glow-300">
                          {actionIcon(entry.action, 13)}
                        </span>
                        {entry.action}
                      </span>
                    </td>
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

export default function AuditPage() {
  return (
    <Suspense fallback={<LoadingState rows={6} />}>
      <AuditEntries />
    </Suspense>
  );
}
