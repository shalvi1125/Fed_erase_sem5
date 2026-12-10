"use client";

import { useQuery } from "@tanstack/react-query";

import { VerifyChain } from "@/components/app/audit-verify";
import { formatBytes } from "@/components/app/outcome";
import { Panel, QueryView, StatusPill, Table, formatDate, formatNumber, shortId } from "@/components/app/ui";
import { ComparisonPanel } from "@/components/dashboards/comparison";
import { HospitalJourney, PlatformJourney } from "@/components/dashboards/journey";
import {
  ActiveModelPanel,
  DeletionsTable,
  JobsPanel,
  MoreLink,
  RecentAuditPanel,
  VersionsPanel,
} from "@/components/dashboards/shared";
import { accessStatus } from "@/lib/access";
import { api, call } from "@/lib/api/client";
import type { User } from "@/lib/auth/session";

function ContributionsPanel({ hospitalId }: { hospitalId: string }) {
  const contributions = useQuery({
    queryKey: ["contributions", hospitalId],
    queryFn: () => call((headers) => api.GET("/hospitals/{hospital_id}/contributions", { params: { path: { hospital_id: hospitalId } }, headers })),
  });
  return (
    <Panel
      title="My contribution history"
      description="One row per training round your hospital's update entered the global model: what was recorded (never the raw data). Erased rows had their stored delta securely deleted by an unlearning job."
    >
      <QueryView
        query={contributions}
        empty={{ title: "No recorded contributions", body: "Rows appear once a federated training job that includes your hospital has finished." }}
      >
        {(data) => (
          <Table label="Contribution history" head={["Training", "Round", "Samples", "Weight", "Weighted update norm", "Cosine to aggregate", "Delta", "Status"]}>
            {[...data]
              .sort((a, b) => b.recorded_at.localeCompare(a.recorded_at) || b.round_index - a.round_index)
              .map((c) => (
                <tr key={`${c.training_job_id}-${c.round_index}`}>
                  <td className="font-mono text-[12px] text-text-muted">{shortId(c.training_job_id)}</td>
                  <td>{c.round_index}</td>
                  <td>{c.num_samples.toLocaleString()}</td>
                  <td>{formatNumber(c.weight)}</td>
                  <td>{formatNumber(c.weighted_delta_l2_norm)}</td>
                  <td>{formatNumber(c.cosine_to_aggregate)}</td>
                  <td className="text-text-muted">{formatBytes(c.delta_size_bytes)}</td>
                  <td className="whitespace-nowrap">
                    {c.deleted_at ? (
                      <span title={`Erased ${formatDate(c.deleted_at)}`}>
                        <StatusPill status="erased" /> <span className="text-[11.5px] text-text-dim">{formatDate(c.deleted_at)}</span>
                      </span>
                    ) : (
                      <StatusPill status="stored" />
                    )}
                  </td>
                </tr>
              ))}
          </Table>
        )}
      </QueryView>
    </Panel>
  );
}

function MyDeletionsPanel() {
  const deletions = useQuery({ queryKey: ["deletions"], queryFn: () => call((headers) => api.GET("/deletion-requests", { headers })), refetchInterval: 15_000 });
  return (
    <Panel
      title="My deletion requests"
      description="Draft a request, then submit it with a fresh password + authenticator check (step-up). A platform admin approves it, also with step-up, and the unlearning job starts."
      actions={<MoreLink href="/app/deletions">New request / submit →</MoreLink>}
    >
      <QueryView
        query={deletions}
        empty={{ title: "No deletion requests", body: "To withdraw your hospital's data from the global model, open Deletions and create a request." }}
      >
        {(data) => <DeletionsTable requests={data} />}
      </QueryView>
    </Panel>
  );
}

/** Hospital admin: my model versions, my contributions, my deletion requests, my audit trail. */
export function HospitalDashboard({ user }: { user: User }) {
  const hospital = useQuery({
    queryKey: ["hospitals", user.hospital_id],
    queryFn: () => call((headers) => api.GET("/hospitals/{hospital_id}", { params: { path: { hospital_id: user.hospital_id ?? "" } }, headers })),
    enabled: user.hospital_id !== null,
  });
  if (!user.hospital_id) {
    return (
      <Panel title="No hospital linked">
        <p className="text-[13px] text-text-muted">This account is not tied to a hospital. Ask a platform admin to invite you for one.</p>
      </Panel>
    );
  }
  return (
    <div className="space-y-5">
      <p className="text-[14px] text-text-muted">
        Signed in for <span className="text-text">{hospital.data?.name ?? "your hospital"}</span>. You see only your hospital&rsquo;s records; other
        hospitals appear only as pseudonymous shares.
      </p>
      <HospitalJourney />
      <div className="grid gap-5 lg:grid-cols-[1fr_1.4fr]">
        <ActiveModelPanel />
        <MyDeletionsPanel />
      </div>
      <VersionsPanel title="My model versions" />
      <ContributionsPanel hospitalId={user.hospital_id} />
      <RecentAuditPanel title="My audit trail" description="Recent entries about your hospital and its users (sign-ins, step-ups, requests, jobs)." />
    </div>
  );
}

function ApprovalInbox({ names }: { names: Map<string, string> }) {
  const deletions = useQuery({ queryKey: ["deletions"], queryFn: () => call((headers) => api.GET("/deletion-requests", { headers })), refetchInterval: 15_000 });
  return (
    <Panel
      title="Approval inbox"
      description="Submitted deletion requests waiting for a platform admin. Approving needs step-up and starts unlearning."
      actions={<MoreLink href="/app/deletions">Review →</MoreLink>}
    >
      <QueryView
        query={{ ...deletions, data: deletions.data?.filter((r) => r.status === "submitted" || r.status === "approved") }}
        empty={{ title: "Nothing to approve", body: "Requests appear here after a hospital admin submits them." }}
      >
        {(data) => <DeletionsTable requests={data} hospitals={names} />}
      </QueryView>
    </Panel>
  );
}

function HospitalsAndInvites() {
  const hospitals = useQuery({ queryKey: ["hospitals"], queryFn: () => call((headers) => api.GET("/hospitals", { headers })) });
  const invitations = useQuery({ queryKey: ["admin", "invitations"], queryFn: () => call((headers) => api.GET("/admin/invitations", { headers })) });
  // "Open" as of the moment the invitations were fetched (render stays pure)
  const now = invitations.dataUpdatedAt;
  return (
    <Panel title="Hospitals and invitations" description="Simulated sites (MedMNIST partitions) and the one-time invitations for their admins." actions={<MoreLink href="/app/admin">Invite →</MoreLink>}>
      <QueryView query={hospitals} empty={{ title: "No hospitals registered", body: "Add hospitals with the CLI (create-hospital) or the demo bootstrap." }}>
        {(data) => (
          <ul className="divide-y divide-line/60 text-[13px]">
            {data.map((h) => {
              const invites = (invitations.data ?? []).filter((i) => i.hospital_id === h.id);
              const accepted = invites.filter((i) => i.used_at).length;
              const open = invites.filter((i) => !i.used_at && Date.parse(i.expires_at) > now).length;
              return (
                <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span>
                    {h.name} <span className="font-mono text-[11.5px] text-text-dim">{h.slug}</span>
                  </span>
                  <span className="text-[12px] text-text-muted">
                    {invitations.isPending ? "…" : `${accepted} accepted · ${open} open invitation${open === 1 ? "" : "s"}`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </QueryView>
    </Panel>
  );
}

const ACCESS_LABEL = { new: "Not invited", invited: "Invited", accepted: "Account created", expired: "Invitation expired" };

function AccessRequests() {
  const requests = useQuery({ queryKey: ["admin", "access-requests"], queryFn: () => call((headers) => api.GET("/admin/access-requests", { headers })) });
  const invitations = useQuery({ queryKey: ["admin", "invitations"], queryFn: () => call((headers) => api.GET("/admin/invitations", { headers })) });
  return (
    <Panel
      title="Access-request inbox"
      description="From the landing page form, newest first. Invite turns a request into a one-time invitation link."
      actions={<MoreLink href="/app/admin">All →</MoreLink>}
    >
      <QueryView query={requests} empty={{ title: "No access requests", body: "Requests submitted on the landing page appear here." }}>
        {(data) => (
          <ul className="divide-y divide-line/60 text-[13px]">
            {data.slice(0, 5).map((r) => {
              const { status } = accessStatus(r.email, invitations.data ?? [], invitations.dataUpdatedAt);
              return (
                <li key={r.id} className="py-2.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span>
                      {r.name} <span className="text-text-dim">· {r.organization}</span>
                    </span>
                    <span className="text-[12px] text-text-dim">{formatDate(r.created_at)}</span>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[12.5px] text-text-muted">{r.message}</p>
                  <p className="mt-1 flex items-center gap-3 text-[12px]">
                    <span className="text-text-dim">{invitations.isPending ? "…" : ACCESS_LABEL[status]}</span>
                    {!invitations.isPending && (status === "new" || status === "expired") ? (
                      <MoreLink href={`/app/admin?request=${r.id}`}>Invite →</MoreLink>
                    ) : null}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </QueryView>
    </Panel>
  );
}

/** Platform admin: hospitals + invites, access requests, approvals, jobs, the comparison table, audit verification. */
export function PlatformDashboard() {
  const hospitals = useQuery({ queryKey: ["hospitals"], queryFn: () => call((headers) => api.GET("/hospitals", { headers })) });
  const names = new Map((hospitals.data ?? []).map((h) => [h.id, h.name]));
  return (
    <div className="space-y-5">
      <PlatformJourney />
      <div className="grid gap-5 lg:grid-cols-[1fr_1.4fr]">
        <ActiveModelPanel />
        <ApprovalInbox names={names} />
      </div>
      <ComparisonPanel />
      <div className="grid gap-5 lg:grid-cols-2">
        <JobsPanel />
        <HospitalsAndInvites />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <AccessRequests />
        <Panel title="Audit chain" description="Re-walks every entry's hash link on the server. Any edited or deleted entry breaks the chain.">
          <div className="flex justify-start">
            <VerifyChain />
          </div>
        </Panel>
      </div>
    </div>
  );
}

/** Auditor: read-only audit log and chain verification. */
export function AuditorDashboard() {
  return (
    <div className="space-y-5">
      <Panel title="Audit chain verification" description="Read-only. The server re-checks every entry's payload hash and its link to the previous entry.">
        <div className="flex justify-start">
          <VerifyChain />
        </div>
      </Panel>
      <RecentAuditPanel title="Latest audit entries" description="Newest first, across all hospitals. Nothing here can be edited." limit={20} />
      <VersionsPanel />
    </div>
  );
}
