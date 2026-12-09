"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { PageHeader, Panel, QueryView, StatusPill, Table, formatDate } from "@/components/app/ui";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Alert, Check, Copy } from "@/components/ui/icons";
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

const SELECT =
  "w-full rounded-2xl border border-line bg-ink-900/55 px-4 py-3 text-[15px] text-text outline-none focus:border-glow-300/70";

function CreatedLink({ created }: { created: Schemas["InvitationCreated"] }) {
  const [copied, setCopied] = useState(false);
  return (
    <div role="status" className="mt-4 rounded-2xl border border-success/30 bg-success/5 p-4 text-[13px]">
      <p className="text-success">Invitation created for {created.email}.</p>
      <p className="mt-1 text-text-muted">
        This link is shown once and works once, until {formatDate(created.expires_at)}. Send it to the invitee over a
        trusted channel.
      </p>
      <div className="mt-3 flex items-center gap-2">
        <code className="flex-1 truncate rounded-xl border border-line bg-ink-900/60 px-3 py-2 font-mono text-[12px]">{created.invite_url}</code>
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(created.invite_url).catch(() => undefined);
            setCopied(true);
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

function InviteForm({ hospitals }: { hospitals: Schemas["HospitalOut"][] }) {
  const client = useQueryClient();
  const {
    register,
    handleSubmit,
    control,
    reset,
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

  return (
    <Panel title="Invite someone" description="Accounts are created only by invitation. Hospital admins are tied to one hospital.">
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
          {invite.isPending ? "Creating…" : "Create invite"}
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

export default function AdminPage() {
  const hospitals = useQuery({ queryKey: ["hospitals"], queryFn: () => call((headers) => api.GET("/hospitals", { headers })) });
  const requests = useQuery({ queryKey: ["admin", "access-requests"], queryFn: () => call((headers) => api.GET("/admin/access-requests", { headers })) });
  const invitations = useQuery({ queryKey: ["admin", "invitations"], queryFn: () => call((headers) => api.GET("/admin/invitations", { headers })) });
  const hospitalName = (id: string | null) => hospitals.data?.find((h) => h.id === id)?.name ?? "—";

  return (
    <>
      <PageHeader
        eyebrow="Platform admin"
        before="People and"
        accent="access"
        after="."
        description="Review access requests from the landing page and invite people. Invitation links are single-use and expire."
      />
      <div className="space-y-5">
        <QueryView query={hospitals} isEmpty={() => false} empty={{ title: "" }} rows={2}>
          {(data) => <InviteForm hospitals={data} />}
        </QueryView>
        <Panel title="Invitations">
          <QueryView query={invitations} empty={{ title: "No invitations yet" }}>
            {(data) => (
              <Table label="Invitations" head={["Email", "Role", "Hospital", "Created", "Expires", "Status"]}>
                {data.map((invitation) => {
                  const expired = !invitation.used_at && new Date(invitation.expires_at).getTime() < Date.now();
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
        <Panel title="Access requests" description="Submitted through the landing page form. Reply by email and invite if appropriate.">
          <QueryView query={requests} empty={{ title: "No access requests yet" }}>
            {(data) => (
              <ul className="space-y-3">
                {data.map((request) => (
                  <li key={request.id} className="rounded-2xl border border-line bg-ink-900/40 p-4 text-[13px]">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-[14px] text-text">
                        {request.name} <span className="text-text-muted">· {request.organization}</span>
                      </span>
                      <span className="text-text-dim">{formatDate(request.created_at)}</span>
                    </div>
                    <a href={`mailto:${request.email}`} className="text-glow-300 hover:text-glow-100">
                      {request.email}
                    </a>
                    <p className="mt-2 whitespace-pre-wrap text-text-muted">{request.message}</p>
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
