"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { describeCost, points, readOutcome } from "@/components/app/outcome";
import { RetryRun } from "@/components/app/retry-run";
import { PageHeader, Panel, QueryView, StatusPill, Table, formatDate, formatNumber, percent, shortId } from "@/components/app/ui";
import { Button } from "@/components/ui/button";
import { TextArea, TextField } from "@/components/ui/field";
import { Alert, Shield } from "@/components/ui/icons";
import { api, call, type Schemas } from "@/lib/api/client";
import { describeError } from "@/lib/api/errors";
import { useSession } from "@/lib/hooks";
import { isRetryable } from "@/lib/journey";
import { canDecideDeletion, canRequestDeletion } from "@/lib/roles";

type Deletion = Schemas["DeletionOut"];

const createSchema = z.object({
  reason: z.string().trim().min(1, "Give a reason for the request.").max(4000, "Use at most 4,000 characters."),
});

function InlineError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="mt-2 flex items-center gap-2 text-[13px] text-danger">
      <Alert size={14} /> {describeError(error)}
    </p>
  );
}

const OPEN = ["draft", "submitted", "approved", "running"];

/** The API allows one open request per hospital, so the form gives way to that request. */
function OpenRequestNote({ request }: { request: Deletion }) {
  const next: Record<string, string> = {
    draft: "Submit it below to send it for approval.",
    submitted: "It is waiting for a platform admin to approve or reject it.",
    approved: "Unlearning has been queued.",
    running: "Unlearning is running now.",
  };
  return (
    <Panel title="New deletion request" description="One open request per hospital at a time.">
      <p className="text-[13px] text-text-muted">
        Your request <span className="font-mono text-text-dim">#{shortId(request.id)}</span> is {request.status}. {next[request.status] ?? ""}
        {request.unlearn_job_id ? (
          <>
            {" "}
            <Link href={`/unlearning/${request.unlearn_job_id}`} className="text-glow-300 hover:text-glow-100">
              Watch it in the Theater →
            </Link>
          </>
        ) : null}
      </p>
    </Panel>
  );
}

function CreateRequest() {
  const client = useQueryClient();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<z.infer<typeof createSchema>>({ resolver: zodResolver(createSchema), defaultValues: { reason: "" } });
  const create = useMutation({
    mutationFn: (reason: string) => call((headers) => api.POST("/deletion-requests", { body: { reason }, headers })),
    onSuccess: () => {
      reset();
      void client.invalidateQueries({ queryKey: ["deletions"] });
    },
  });
  return (
    <Panel
      title="New deletion request"
      description="Creates a draft for your hospital. Submitting it needs a fresh identity check; a platform admin other than you must approve it."
    >
      <form noValidate onSubmit={handleSubmit(({ reason }) => create.mutate(reason))}>
        <TextArea label="Reason" rows={3} error={errors.reason?.message} {...register("reason")} />
        <InlineError error={create.error} />
        <div className="mt-3 flex justify-end">
          <Button type="submit" disabled={create.isPending}>
            {create.isPending ? "Creating…" : "Create draft"}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

/**
 * Outcome of a finished request. Rule 2: forgetting, utility, distance to the
 * retrained reference and cost are always shown together, for every attempt.
 */
function Outcome({ result }: { result: Record<string, unknown> }) {
  const view = readOutcome(result);
  return (
    <div className="mt-4 space-y-3 rounded-2xl border border-line bg-ink-900/40 p-4">
      <p className="text-[13px]">
        Outcome: <span className="text-text">{view.outcome}</span>
        {view.promotedVersion !== null ? (
          <> · promoted <span className="text-text">v{view.promotedVersion}</span></>
        ) : null}
        {view.totalCost ? <span className="text-text-muted"> · total cost {describeCost(view.totalCost)}</span> : null}
      </p>
      <dl className="grid gap-x-6 gap-y-1 text-[12px] text-text-muted sm:grid-cols-2">
        <div>
          <dt className="inline">Original model: </dt>
          <dd className="inline text-text">
            test {percent(view.original?.testAccuracy)} · this hospital&rsquo;s data {percent(view.original?.targetAccuracy)}
          </dd>
        </div>
        <div>
          <dt className="inline">Retrained without the hospital (reference): </dt>
          <dd className="inline text-text">
            test {percent(view.reference?.testAccuracy)} · this hospital&rsquo;s data {percent(view.reference?.targetAccuracy)}
          </dd>
        </div>
      </dl>
      {view.attempts.length > 0 ? (
        <Table
          label="Unlearning attempts"
          head={["Attempt", "Strategy", "Version", "Verification", "Utility (test acc.)", "Forgetting (hospital acc.)", "Distance ratio", "Cost", "Failed checks"]}
        >
          {view.attempts.map((attempt) => (
            <tr key={String(attempt.attempt)}>
              <td>{formatNumber(attempt.attempt)}</td>
              <td>{attempt.strategy}</td>
              <td>v{formatNumber(attempt.version)}</td>
              <td>
                <StatusPill status={attempt.passed ? "passed" : "failed"} />
              </td>
              <td>
                {percent(attempt.testAccuracy)}
                <span className="block text-[11px] text-text-dim">
                  {attempt.utilityDrop === null ? "—" : points(-attempt.utilityDrop)} vs ref
                </span>
              </td>
              <td>
                {percent(attempt.targetAccuracy)}
                <span className="block text-[11px] text-text-dim">{points(attempt.forgettingGap)} vs ref</span>
              </td>
              <td>{formatNumber(attempt.distanceRatio)}</td>
              <td className="text-text-muted">{describeCost(attempt.cost)}</td>
              <td className="text-text-muted">{attempt.failedChecks.join(", ") || "none"}</td>
            </tr>
          ))}
        </Table>
      ) : null}
      {view.notProven ? <p className="text-[12px] text-text-dim">{view.notProven}</p> : null}
    </div>
  );
}

function DeletionCard({ request, role, hospital }: { request: Deletion; role: string; hospital?: string }) {
  const client = useQueryClient();
  const [note, setNote] = useState("");
  const done = () => void client.invalidateQueries({ queryKey: ["deletions"] });
  const submit = useMutation({
    mutationFn: () =>
      call((headers) => api.POST("/deletion-requests/{request_id}/submit", { params: { path: { request_id: request.id } }, headers }), {
        stepUp: true,
      }),
    onSuccess: done,
  });
  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") =>
      decision === "approve"
        ? call(
            (headers) =>
              api.POST("/deletion-requests/{request_id}/approve", { params: { path: { request_id: request.id } }, body: { note }, headers }),
            { stepUp: true },
          )
        : call((headers) =>
            api.POST("/deletion-requests/{request_id}/reject", { params: { path: { request_id: request.id } }, body: { note }, headers }),
          ),
    onSuccess: done,
  });

  return (
    <li className="rounded-2xl border border-line bg-ink-900/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex items-center gap-3">
          <StatusPill status={request.status} />
          {hospital ? <span className="text-[14px] text-text">{hospital}</span> : null}
          <span className="font-mono text-[12px] text-text-dim">#{shortId(request.id)}</span>
        </span>
        <span className="text-[12px] text-text-dim">
          Created {formatDate(request.created_at)}
          {request.submitted_at ? ` · submitted ${formatDate(request.submitted_at)}` : ""}
          {request.decided_at ? ` · decided ${formatDate(request.decided_at)}` : ""}
        </span>
      </div>
      <p className="mt-3 text-[14px] whitespace-pre-wrap">{request.reason}</p>
      {request.decision_note ? <p className="mt-2 text-[13px] text-text-muted">Decision note: {request.decision_note}</p> : null}

      {request.status === "draft" && canRequestDeletion(role) ? (
        <div className="mt-4">
          <Button onClick={() => submit.mutate()} disabled={submit.isPending}>
            <Shield size={15} /> {submit.isPending ? "Submitting…" : "Submit for approval"}
          </Button>
          <InlineError error={submit.error} />
        </div>
      ) : null}

      {request.status === "submitted" && canDecideDeletion(role) ? (
        <div className="mt-4 space-y-3">
          <TextField label="Decision note (optional)" value={note} maxLength={4000} onChange={(event) => setNote(event.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => decide.mutate("approve")} disabled={decide.isPending}>
              <Shield size={15} /> Approve and start unlearning
            </Button>
            <Button variant="danger" onClick={() => decide.mutate("reject")} disabled={decide.isPending}>
              Reject
            </Button>
          </div>
          <InlineError error={decide.error} />
        </div>
      ) : null}

      {isRetryable(request) ? (
        <div className="mt-4 space-y-3" data-retryable>
          <p className="text-[13px] text-text-muted">
            The run stopped before it could make a new model, so nothing changed. The approval still stands.{" "}
            {canDecideDeletion(role) ? "Run it again on the same model; it asks for your password and code." : "A platform admin can run it again; you don't need to ask again."}
          </p>
          {canDecideDeletion(role) ? <RetryRun requestId={request.id} /> : null}
        </div>
      ) : null}

      {request.unlearn_job_id ? (
        <p className="mt-3 text-[13px]">
          <Link href={`/unlearning/${request.unlearn_job_id}`} className="text-glow-300 hover:text-glow-100">
            {request.status === "approved" || request.status === "running" ? "Watch the unlearning live in the Theater →" : "Replay the unlearning in the Theater →"}
          </Link>
        </p>
      ) : null}
      {request.result ? <Outcome result={request.result} /> : null}
    </li>
  );
}

export default function DeletionsPage() {
  const session = useSession();
  const role = session.status === "authenticated" ? session.user.role : "";
  const requests = useQuery({
    queryKey: ["deletions"],
    queryFn: () => call((headers) => api.GET("/deletion-requests", { headers })),
    refetchInterval: (query) => (query.state.data?.some((r) => r.status === "approved" || r.status === "running") ? 5_000 : 30_000),
  });
  const hospitals = useQuery({
    queryKey: ["hospitals"],
    queryFn: () => call((headers) => api.GET("/hospitals", { headers })),
    enabled: role !== "" && role !== "hospital_admin",
  });
  const hospitalName = (id: string) => hospitals.data?.find((h) => h.id === id)?.name;
  const open = requests.data?.find((r) => OPEN.includes(r.status));
  return (
    <>
      <PageHeader
        eyebrow="Right to be forgotten"
        before="Deletion"
        accent="requests"
        description={
          role === "hospital_admin"
            ? "Ask for your hospital's data to be removed from the global model: create a request, submit it, and a platform admin approves it. Unlearning then runs, is checked against a model retrained without your data, and escalates to a stronger method if the check fails."
            : "Hospital admins create and submit requests; a platform admin approves or rejects them. Unlearning then runs, is checked against a model retrained without that hospital, and escalates to a stronger method if the check fails."
        }
      />
      <div className="space-y-5">
        {canRequestDeletion(role) && open ? <OpenRequestNote request={open} /> : null}
        {canRequestDeletion(role) && requests.isSuccess && !open ? <CreateRequest /> : null}
        <Panel title="Requests" description={role === "hospital_admin" ? "Your hospital's requests." : "Requests from all hospitals."}>
          <QueryView
            query={requests}
            empty={{
              title: "No deletion requests",
              body: canRequestDeletion(role) ? (
                "Create one above. It stays a draft until you submit it."
              ) : (
                <>
                  Hospital admins create deletion requests from their own accounts.{" "}
                  {canDecideDeletion(role) ? (
                    <Link href="/app/admin#invite" className="text-glow-300 hover:text-glow-100">
                      Invite a hospital admin
                    </Link>
                  ) : null}
                </>
              ),
            }}
          >
            {(data) => (
              <ul className="space-y-3">
                {data.map((request) => (
                  <DeletionCard key={request.id} request={request} role={role} hospital={role === "hospital_admin" ? undefined : hospitalName(request.hospital_id)} />
                ))}
              </ul>
            )}
          </QueryView>
        </Panel>
      </div>
    </>
  );
}
