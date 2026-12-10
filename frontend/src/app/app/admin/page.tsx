"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { PageHeader, Panel, QueryView, StatusPill, Table, formatDate } from "@/components/app/ui";
import { Button, buttonClass } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Alert, Check, Copy, Mail, Plus } from "@/components/ui/icons";
import { LoadingState } from "@/components/ui/states";
import { accessStatus } from "@/lib/access";
import { api, call, type Schemas } from "@/lib/api/client";
import { describeError } from "@/lib/api/errors";
import { ROLE_LABEL, roleLabel } from "@/lib/roles";

const inviteSchema = z
  .object({
    email: z.string().trim().min(3, "Enter an email address.").max(320).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter a valid email address."),
    role: z.enum(["platform_admin", "hospital_admin", "auditor"]),
    hospital_id: z.string(),
  })
  .superRefine((value, ctx) => {
    if (value.role === "hospital_admin" && !value.hospital_id) {
      ctx.addIssue({ code: "custom", path: ["hospital_id"], message: "Choose the hospital this admin belongs to." });
    }
  });
type InviteValues = z.infer<typeof inviteSchema>;

/** An email to put into the invite form (nonce: clicking the same request twice refills it). */
interface Prefill {
  email: string;
  nonce: number;
}

const SELECT =
  "w-full rounded-2xl border border-line bg-ink-900/55 px-4 py-3 text-[15px] text-text outline-none focus:border-glow-300/70";

/** A mailto: link that opens the admin's own mail app with the invitation filled in. */
function mailtoInvite(created: Schemas["InvitationCreated"]): string {
  const subject = "Your FedErase invitation";
  const body = [
    `You have been invited to FedErase as ${roleLabel(created.role)}.`,
    "",
    `Open this link to choose your password. It works once and expires ${formatDate(created.expires_at)}:`,
    created.invite_url,
  ].join("\n");
  return `mailto:${encodeURIComponent(created.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function CreatedLink({ created }: { created: Schemas["InvitationCreated"] }) {
  const [copied, setCopied] = useState(false);
  return (
    <div role="status" className="mt-4 rounded-2xl border border-success/30 bg-success/5 p-4 text-[13px]">
      <p className="text-success">Invitation created for {created.email}.</p>
      <p className="mt-1 text-text-muted">
        FedErase does not send emails. Send this link to {created.email} yourself (email, chat…). It works once, expires{" "}
        {formatDate(created.expires_at)}, and is shown only now.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-xl border border-line bg-ink-900/60 px-3 py-2 font-mono text-[12px]">{created.invite_url}</code>
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(created.invite_url).catch(() => undefined);
            setCopied(true);
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy link"}
        </Button>
        <a href={mailtoInvite(created)} className={buttonClass("ghost", "sm")}>
          <Mail size={14} /> Open in my email app
        </a>
      </div>
      <p className="mt-3 text-[12.5px] text-text-dim">
        Trying it yourself on this computer? Open the link in a private window. A browser holds one signed-in account at a time, so opening it here
        signs you out of this admin account.
      </p>
    </div>
  );
}

function InviteForm({ hospitals, prefill }: { hospitals: Schemas["HospitalOut"][]; prefill: Prefill | null }) {
  const client = useQueryClient();
  const {
    register,
    handleSubmit,
    control,
    reset,
    setValue,
    setFocus,
    formState: { errors },
  } = useForm<InviteValues>({ resolver: zodResolver(inviteSchema), defaultValues: { email: "", role: "hospital_admin", hospital_id: "" } });
  const role = useWatch({ control, name: "role" });
  const invite = useMutation({
    mutationFn: (values: InviteValues) =>
      call((headers) =>
        api.POST("/admin/invitations", {
          body: { email: values.email, role: values.role, hospital_id: values.role === "hospital_admin" ? values.hospital_id : null },
          headers,
        }),
      ),
    onSuccess: () => {
      reset({ email: "", role, hospital_id: "" });
      void client.invalidateQueries({ queryKey: ["admin", "invitations"] });
    },
  });

  // "Invite" on an access request: fill in the email, then ask for the hospital.
  const prefillEmail = prefill?.email;
  const prefillNonce = prefill?.nonce;
  useEffect(() => {
    if (prefillEmail === undefined) return;
    setValue("email", prefillEmail);
    setValue("role", "hospital_admin");
    document.getElementById("invite")?.scrollIntoView({ behavior: "smooth", block: "start" });
    setFocus("hospital_id");
  }, [prefillEmail, prefillNonce, setValue, setFocus]);

  return (
    <Panel
      title="Invite someone"
      description="Accounts are created only by invitation. Hospital admins request deletions for one hospital; platform admins train and approve; auditors only read."
    >
      <form noValidate onSubmit={handleSubmit((values) => invite.mutate(values))} className="grid gap-3 md:grid-cols-[1.4fr_1fr_1fr_auto] md:items-start">
        <TextField label="Email" type="email" autoComplete="off" error={errors.email?.message} {...register("email")} />
        <div>
          <label htmlFor="invite-role" className="mb-1.5 block text-[13px] text-text-muted">
            Role
          </label>
          <select id="invite-role" className={SELECT} {...register("role")}>
            {Object.entries(ROLE_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="invite-hospital" className="mb-1.5 block text-[13px] text-text-muted">
            Hospital
          </label>
          <select
            id="invite-hospital"
            className={SELECT}
            disabled={role !== "hospital_admin"}
            aria-invalid={errors.hospital_id ? true : undefined}
            aria-describedby={errors.hospital_id ? "invite-hospital-error" : undefined}
            {...register("hospital_id")}
          >
            <option value="">{role === "hospital_admin" ? "Choose…" : "Not needed"}</option>
            {hospitals.map((hospital) => (
              <option key={hospital.id} value={hospital.id}>
                {hospital.name}
              </option>
            ))}
          </select>
          {errors.hospital_id ? (
            <p id="invite-hospital-error" role="alert" className="mt-1.5 text-[13px] text-danger">
              {errors.hospital_id.message}
            </p>
          ) : null}
        </div>
        <Button type="submit" className="md:mt-[26px]" size="lg" disabled={invite.isPending}>
          {invite.isPending ? "Creating…" : "Create invite link"}
        </Button>
      </form>
      {invite.error ? (
        <p role="alert" className="mt-3 flex items-center gap-2 text-[13px] text-danger">
          <Alert size={14} /> {describeError(invite.error)}
        </p>
      ) : null}
      {invite.data ? <CreatedLink created={invite.data} /> : null}
    </Panel>
  );
}

const ACCESS_LABEL = { new: "Not invited yet", invited: "Invited, link not used yet", accepted: "Account created", expired: "Invitation expired" };
const ACCESS_PILL = { new: "new", invited: "invited", accepted: "accepted", expired: "expired" };

function AccessRequests({
  requests,
  invitations,
  checkedAt,
  onInvite,
}: {
  requests: Schemas["AccessRequestOut"][];
  invitations: Schemas["InvitationOut"][];
  checkedAt: number;
  onInvite: (email: string) => void;
}) {
  return (
    <ul className="space-y-3">
      {requests.map((request) => {
        const { status, invitation } = accessStatus(request.email, invitations, checkedAt);
        return (
          <li key={request.id} className="rounded-2xl border border-line bg-ink-900/40 p-4 text-[13px]">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-[14px] text-text">
                  {request.name} <span className="text-text-muted">· {request.organization}</span>
                </p>
                <a href={`mailto:${request.email}`} className="text-glow-300 hover:text-glow-100">
                  {request.email}
                </a>
                <span className="text-text-dim"> · {formatDate(request.created_at)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-2 text-[12px] text-text-muted">
                  <StatusPill status={ACCESS_PILL[status]} /> {ACCESS_LABEL[status]}
                  {invitation && status !== "new" ? ` (${roleLabel(invitation.role)})` : ""}
                </span>
                {status === "new" || status === "expired" ? (
                  <Button size="sm" onClick={() => onInvite(request.email)}>
                    <Plus size={14} /> {status === "new" ? "Invite" : "Invite again"}
                  </Button>
                ) : null}
              </div>
            </div>
            <p className="mt-2 whitespace-pre-wrap text-text-muted">{request.message}</p>
          </li>
        );
      })}
    </ul>
  );
}

function AdminContent() {
  const params = useSearchParams();
  const hospitals = useQuery({ queryKey: ["hospitals"], queryFn: () => call((headers) => api.GET("/hospitals", { headers })) });
  const requests = useQuery({ queryKey: ["admin", "access-requests"], queryFn: () => call((headers) => api.GET("/admin/access-requests", { headers })) });
  const invitations = useQuery({ queryKey: ["admin", "invitations"], queryFn: () => call((headers) => api.GET("/admin/invitations", { headers })) });
  const hospitalName = (id: string | null) => hospitals.data?.find((h) => h.id === id)?.name ?? "—";
  const [clicked, setClicked] = useState<Prefill | null>(null);
  // Arriving from the overview's "Invite" on one request (?request=<id>; no email in the URL).
  const fromUrl = requests.data?.find((r) => r.id === params.get("request"));
  const prefill = clicked ?? (fromUrl ? { email: fromUrl.email, nonce: 0 } : null);
  const pending = (requests.data ?? []).filter((r) => accessStatus(r.email, invitations.data ?? [], invitations.dataUpdatedAt).status === "new").length;

  return (
    <>
      <PageHeader
        eyebrow="Platform admin"
        before="People and"
        accent="access"
        after="."
        description="Invite people directly, or from an access request below. Each invitation is a one-time link that you send to the person; they choose a password and set up an authenticator app."
      />
      <div className="space-y-5">
        <section id="invite" className="scroll-mt-36">
          <QueryView query={hospitals} isEmpty={() => false} empty={{ title: "" }} rows={2}>
            {(data) => <InviteForm hospitals={data} prefill={prefill} />}
          </QueryView>
        </section>
        <Panel
          title="Access requests"
          description={
            pending > 0
              ? `${pending} waiting for an invitation. Choose Invite, pick the role and hospital, then send the link to the person.`
              : "Submitted through the landing page form. Choose Invite to turn a request into an account."
          }
        >
          <QueryView query={requests} empty={{ title: "No access requests yet", body: "Requests from the landing page's Request access form appear here." }}>
            {(data) => (
              <AccessRequests
                requests={data}
                invitations={invitations.data ?? []}
                checkedAt={invitations.dataUpdatedAt}
                onInvite={(email) => setClicked({ email, nonce: Date.now() })}
              />
            )}
          </QueryView>
        </Panel>
        <Panel title="Invitations" description="Links are not stored, so a lost link cannot be shown again: create a new invitation instead.">
          <QueryView query={invitations} empty={{ title: "No invitations yet" }}>
            {(data) => (
              <Table label="Invitations" head={["Email", "Role", "Hospital", "Created", "Expires", "Status"]}>
                {data.map((invitation) => {
                  const expired = !invitation.used_at && new Date(invitation.expires_at).getTime() < invitations.dataUpdatedAt;
                  return (
                    <tr key={invitation.id}>
                      <td>{invitation.email}</td>
                      <td className="text-text-muted">{roleLabel(invitation.role)}</td>
                      <td className="text-text-muted">{hospitalName(invitation.hospital_id)}</td>
                      <td className="whitespace-nowrap text-text-muted">{formatDate(invitation.created_at)}</td>
                      <td className="whitespace-nowrap text-text-muted">{formatDate(invitation.expires_at)}</td>
                      <td>
                        <StatusPill status={invitation.used_at ? "accepted" : expired ? "expired" : "open"} />
                      </td>
                    </tr>
                  );
                })}
              </Table>
            )}
          </QueryView>
        </Panel>
      </div>
    </>
  );
}

export default function AdminPage() {
  return (
    <Suspense fallback={<LoadingState rows={4} />}>
      <AdminContent />
    </Suspense>
  );
}
