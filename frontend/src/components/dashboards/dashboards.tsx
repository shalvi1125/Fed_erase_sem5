"use client";

import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import type { ReactNode } from "react";

import { AuditWhy } from "@/components/app/audit-chain";
import { VerifyChain } from "@/components/app/audit-verify";
import { formatBytes } from "@/components/app/outcome";
import { RejoinHospital } from "@/components/app/rejoin-hospital";
import { Panel, QueryView, StatusPill, Table, formatDate, formatNumber, shortId } from "@/components/app/ui";
import { ComparisonPanel } from "@/components/dashboards/comparison";
import { HospitalJourney, PlatformJourney } from "@/components/dashboards/journey";
import { ActiveModelPanel, DeletionsTable, MoreLink, RecentAuditPanel, VersionsPanel } from "@/components/dashboards/shared";
import { Check, Hospital, Mail, User } from "@/components/ui/icons";
import { accessStatus } from "@/lib/access";
import { api, call, type Schemas } from "@/lib/api/client";
import type { User as SessionUser } from "@/lib/auth/session";

/** "Hospital A (simulated PathMNIST partition)" -> "Hospital A". */
export const shortHospitalName = (name: string): string => name.replace(/\s*\(.*\)\s*$/, "");

function Chip({ tone, icon, children }: { tone: "ok" | "info" | "muted"; icon: ReactNode; children: ReactNode }) {
  const tones = {
    ok: "border-success/35 bg-success/10 text-success",
    info: "border-glow-300/35 bg-blue-700/15 text-glow-100",
    muted: "border-line bg-text/5 text-text-dim",
  };
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11.5px] whitespace-nowrap ${tones[tone]}`}>{icon}{children}</span>;
}

type Contribution = Schemas["ContributionOut"];

/** One square per recorded round: filled while the update is stored, ticked once erased. */
function RoundStrip({ rows }: { rows: Contribution[] }) {
  const sorted = [...rows].sort((a, b) => a.round_index - b.round_index);
  return (
    <ol className="flex flex-wrap gap-1.5" aria-label="Rounds">
      {sorted.map((c, i) => (
        <motion.li
          key={c.round_index}
          initial={{ opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: i * 0.05, type: "spring", stiffness: 400, damping: 24 }}
          title={`Round ${c.round_index}: ${c.num_samples.toLocaleString()} samples, weight ${formatNumber(c.weight)}${c.deleted_at ? `, erased ${formatDate(c.deleted_at)}` : ", stored"}`}
          className={`flex h-9 w-9 flex-col items-center justify-center rounded-lg border text-[10.5px] leading-none ${
            c.deleted_at ? "border-success/40 bg-success/10 text-success" : "border-glow-300/40 bg-blue-700/20 text-glow-100"
          }`}
        >
          {c.deleted_at ? <Check size={12} /> : <span className="h-1.5 w-1.5 rounded-full bg-glow-300" />}
          <span className="mt-1">R{c.round_index}</span>
        </motion.li>
      ))}
    </ol>
  );
}

function ContributionsPanel({ hospitalId }: { hospitalId: string }) {
  const contributions = useQuery({
    queryKey: ["contributions", hospitalId],
    queryFn: () => call((headers) => api.GET("/hospitals/{hospital_id}/contributions", { params: { path: { hospital_id: hospitalId } }, headers })),
  });
  return (
    <Panel title="My contribution history" description="Each square is a round your update went into the model. Only update metadata is kept here, never data.">
      <QueryView query={contributions} empty={{ title: "No recorded contributions", body: "Rounds appear once a training run that includes your hospital finishes." }}>
        {(data) => {
          const runs = [...new Set(data.map((c) => c.training_job_id))];
          return (
            <div className="space-y-4">
              {runs.map((run) => {
                const rows = data.filter((c) => c.training_job_id === run);
                const erased = rows.filter((c) => c.deleted_at).length;
                const first = rows[0]!;
                return (
                  <div key={run} className="rounded-2xl border border-line bg-ink-900/40 p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                      <span className="text-text-muted">
                        Training <span className="font-mono text-text-dim">{shortId(run)}</span> · {first.num_samples.toLocaleString()} samples · weight {formatNumber(first.weight)}
                      </span>
                      {erased === rows.length ? (
                        <Chip tone="ok" icon={<Check size={11} />}>All {rows.length} erased</Chip>
                      ) : (
                        <Chip tone="info" icon={<span className="h-1.5 w-1.5 rounded-full bg-glow-300" />}>{rows.length - erased} stored</Chip>
                      )}
                    </div>
                    <RoundStrip rows={rows} />
                  </div>
                );
              })}
              <details className="text-[12.5px]">
                <summary className="cursor-pointer text-text-dim hover:text-text-muted">Show the numbers</summary>
                <div className="mt-2">
                  <Table label="Contribution history" head={["Training", "Round", "Samples", "Weight", "Update norm", "Cosine", "Delta", "Status"]}>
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
                          <td className="whitespace-nowrap">{c.deleted_at ? <StatusPill status="erased" /> : <StatusPill status="stored" />}</td>
                        </tr>
                      ))}
                  </Table>
                </div>
              </details>
            </div>
          );
        }}
      </QueryView>
    </Panel>
  );
}

function MyDeletionsPanel() {
  const deletions = useQuery({ queryKey: ["deletions"], queryFn: () => call((headers) => api.GET("/deletion-requests", { headers })), refetchInterval: 15_000 });
  return (
    <Panel title="My deletion requests" description="Create, submit, then a platform admin approves." actions={<MoreLink href="/app/deletions">Open Deletions →</MoreLink>}>
      <QueryView query={deletions} empty={{ title: "No deletion requests", body: "Open Deletions to ask for your hospital's data to be removed." }}>
        {(data) => <DeletionsTable requests={data} />}
      </QueryView>
    </Panel>
  );
}

/** Hospital admin: my model versions, my contributions, my deletion requests, my audit trail. */
export function HospitalDashboard({ user }: { user: SessionUser }) {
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
      <p className="flex flex-wrap items-center gap-2 text-[13.5px] text-text-muted">
        <span aria-hidden className="flex h-7 w-7 items-center justify-center rounded-lg border border-line-strong text-glow-300">
          <Hospital size={15} />
        </span>
        Signed in for <span className="text-text">{hospital.data?.name ?? "your hospital"}</span>
        <span className="text-text-dim">· you see only your hospital&rsquo;s records</span>
      </p>
      <HospitalJourney />
      <div className="grid gap-5 lg:grid-cols-[1fr_1.4fr]">
        <ActiveModelPanel />
        <MyDeletionsPanel />
      </div>
      <VersionsPanel title="My model versions" />
      <ContributionsPanel hospitalId={user.hospital_id} />
      <RecentAuditPanel title="My audit trail" description="Sign-ins, step-ups, requests and jobs for your hospital." />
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
    <Panel title="Hospitals and invitations" description="Simulated MedMNIST partitions and their admins." actions={<MoreLink href="/app/admin">Invite →</MoreLink>}>
      <QueryView query={hospitals} empty={{ title: "No hospitals registered", body: "Add hospitals with the CLI (create-hospital) or the demo bootstrap." }}>
        {(data) => (
          <ul className="space-y-2">
            {data.map((h, i) => {
              const invites = (invitations.data ?? []).filter((inv) => inv.hospital_id === h.id);
              const accepted = invites.filter((inv) => inv.used_at).length;
              const open = invites.filter((inv) => !inv.used_at && Date.parse(inv.expires_at) > now).length;
              return (
                <motion.li
                  key={h.id}
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: i * 0.06 }}
                  className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-ink-900/40 px-3 py-2.5"
                >
                  <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg border border-line-strong text-glow-300">
                    <Hospital size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px]">{shortHospitalName(h.name)}</span>
                    <span className="text-[11.5px] text-text-dim">
                      {h.withdrawn ? "data unlearned · left out of new training runs" : h.rejoined_at ? "rejoined · in the next training run" : "simulated partition"}
                    </span>
                  </span>
                  {invitations.isPending ? (
                    <span className="text-[12px] text-text-dim">…</span>
                  ) : (
                    <span className="flex flex-wrap gap-1.5">
                      <Chip tone={accepted ? "ok" : "muted"} icon={<User size={11} />}>
                        {accepted} admin{accepted === 1 ? "" : "s"}
                      </Chip>
                      {open ? (
                        <Chip tone="info" icon={<Mail size={11} />}>
                          {open} open link{open === 1 ? "" : "s"}
                        </Chip>
                      ) : null}
                    </span>
                  )}
                  {h.withdrawn ? <RejoinHospital hospitalId={h.id} /> : null}
                </motion.li>
              );
            })}
          </ul>
        )}
      </QueryView>
    </Panel>
  );
}

const ACCESS_LABEL = { new: "Not invited", invited: "Invited", accepted: "Account created", expired: "Invitation expired" };
const ACCESS_TONE = { new: "warn", invited: "info", accepted: "ok", expired: "muted" } as const;

function AccessRequests() {
  const requests = useQuery({ queryKey: ["admin", "access-requests"], queryFn: () => call((headers) => api.GET("/admin/access-requests", { headers })) });
  const invitations = useQuery({ queryKey: ["admin", "invitations"], queryFn: () => call((headers) => api.GET("/admin/invitations", { headers })) });
  return (
    <Panel title="Access-request inbox" description="From the landing page form." actions={<MoreLink href="/app/admin">All →</MoreLink>}>
      <QueryView query={requests} empty={{ title: "No access requests", body: "Requests submitted on the landing page appear here." }}>
        {(data) => (
          <ul className="space-y-2">
            {data.slice(0, 5).map((r, i) => {
              const { status } = accessStatus(r.email, invitations.data ?? [], invitations.dataUpdatedAt);
              const tone = ACCESS_TONE[status];
              return (
                <motion.li
                  key={r.id}
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: i * 0.06 }}
                  className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-ink-900/40 px-3 py-2.5"
                >
                  <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-full border border-line-strong bg-blue-700/20 text-[13px] text-glow-100 uppercase">
                    {r.name.trim().charAt(0) || "?"}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px]">
                      {r.name} <span className="text-text-dim">· {r.organization}</span>
                    </span>
                    <span className="block truncate text-[11.5px] text-text-dim" title={r.message}>
                      {formatDate(r.created_at)} · {r.message}
                    </span>
                  </span>
                  {invitations.isPending ? (
                    <span className="text-[12px] text-text-dim">…</span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <Chip tone={tone === "warn" ? "muted" : tone} icon={tone === "ok" ? <Check size={11} /> : <Mail size={11} />}>
                        {ACCESS_LABEL[status]}
                      </Chip>
                      {status === "new" || status === "expired" ? <MoreLink href={`/app/admin?request=${r.id}`}>Invite →</MoreLink> : null}
                    </span>
                  )}
                </motion.li>
              );
            })}
          </ul>
        )}
      </QueryView>
    </Panel>
  );
}

/** Platform admin: next step, active model, approvals, the comparison charts, hospitals and access requests. */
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
        <HospitalsAndInvites />
        <AccessRequests />
      </div>
    </div>
  );
}

/** Auditor: read-only audit log and chain verification. */
export function AuditorDashboard() {
  return (
    <div className="space-y-5">
      <Panel title="Why the audit log matters" description="The server re-checks every entry's hash and its link to the one before." actions={<VerifyChain />}>
        <AuditWhy />
      </Panel>
      <RecentAuditPanel title="Latest audit entries" description="Newest first, across all hospitals. Nothing here can be edited." limit={20} />
      <VersionsPanel />
    </div>
  );
}
