/**
 * The train -> delete -> unlearn -> verify cycle as steps per role, each with its
 * state read from live platform data (jobs, models, invitations, deletion requests).
 * Pure functions: the overview fetches the data and renders what these return.
 */

export type StepState = "done" | "active" | "todo" | "waiting" | "failed";
export type StepIcon = "train" | "invite" | "request" | "submit" | "approve" | "watch" | "result";
/** Who carries the step out ("system": the job runner, no one has to act). */
export type StepActor = "platform_admin" | "hospital_admin" | "system";

export interface JourneyStep {
  key: string;
  title: string;
  /** One or two words for the flowchart node. */
  short: string;
  icon: StepIcon;
  actor: StepActor;
  /** What this step means right now, in one sentence. */
  detail: string;
  state: StepState;
  action?: { label: string; href: string };
}

type Draft = Omit<JourneyStep, "short" | "icon" | "actor">;

const META: Record<string, Pick<JourneyStep, "short" | "icon" | "actor">> = {
  train: { short: "Train", icon: "train", actor: "platform_admin" },
  invite: { short: "Invite", icon: "invite", actor: "platform_admin" },
  request: { short: "Request", icon: "request", actor: "hospital_admin" },
  create: { short: "Request", icon: "request", actor: "hospital_admin" },
  submit: { short: "Submit", icon: "submit", actor: "hospital_admin" },
  approve: { short: "Approve", icon: "approve", actor: "platform_admin" },
  watch: { short: "Unlearn", icon: "watch", actor: "system" },
  result: { short: "New model", icon: "result", actor: "system" },
};

const finish = (steps: Draft[]): JourneyStep[] => steps.map((step) => ({ ...step, ...META[step.key]! }));

export interface JobLike {
  id: string;
  type: string;
  status: string;
  created_at: string;
}

export interface DeletionLike {
  id: string;
  status: string;
  unlearn_job_id: string | null;
  created_at: string;
}

export interface InviteLike {
  role: string;
  used_at: string | null;
  expires_at: string;
}

const ACTIVE = ["queued", "running"];
const AFTER_SUBMIT = ["submitted", "approved", "running", "completed", "failed", "rejected"];
const APPROVED = ["approved", "running", "completed", "failed"];

const newest = <T extends { created_at: string }>(items: readonly T[]): T | undefined =>
  [...items].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];

function trainingStep(jobs: readonly JobLike[], hasModel: boolean, canTrain: boolean): Draft {
  const base = { key: "train", title: "Train the global model" };
  const training = newest(jobs.filter((j) => j.type === "fl_training"));
  if (training && ACTIVE.includes(training.status)) {
    return {
      ...base,
      state: "active",
      detail: training.status === "queued" ? "Training is queued and starts when the job runner is free." : "Training is running across the hospitals.",
      action: { label: "Watch training progress", href: `/app/jobs/${training.id}` },
    };
  }
  if (hasModel) {
    return { ...base, state: "done", detail: "A trained global model is active.", action: { label: "View models", href: "/app/models" } };
  }
  if (training?.status === "failed") {
    return {
      ...base,
      state: "failed",
      detail: canTrain ? "The last training run failed. See why, then start it again." : "The last training run failed; a platform admin needs to start it again.",
      action: { label: "See what happened", href: `/app/jobs/${training.id}` },
    };
  }
  return canTrain
    ? { ...base, state: "todo", detail: "Run federated averaging across the hospitals. The result becomes model v0.", action: { label: "Start training", href: "/app/jobs" } }
    : { ...base, state: "waiting", detail: "Waiting for a platform admin to start federated training." };
}

function unlearningStep(deletions: readonly DeletionLike[], jobs: readonly JobLike[]): Draft {
  const base = { key: "watch", title: "Watch the unlearning" };
  const request = newest(deletions.filter((d) => d.unlearn_job_id !== null));
  const job = request ? jobs.find((j) => j.id === request.unlearn_job_id) : undefined;
  if (!request || !request.unlearn_job_id) {
    return { ...base, state: "waiting", detail: "After approval, the Theater shows every recorded step as it happens." };
  }
  const href = `/unlearning/${request.unlearn_job_id}`;
  if (request.status === "approved" || request.status === "running" || (job && ACTIVE.includes(job.status))) {
    return { ...base, state: "active", detail: "Unlearning is running now.", action: { label: "Watch it live", href } };
  }
  if (request.status === "failed") {
    return { ...base, state: "failed", detail: "No strategy passed verification, so nothing was promoted. The Theater shows why.", action: { label: "Open the Theater", href } };
  }
  return { ...base, state: "done", detail: "Replay it step by step, measured against a model retrained without the hospital.", action: { label: "Replay in the Theater", href } };
}

function resultStep(deletions: readonly DeletionLike[], derivedVersions: number, href: string, actionLabel: string): Draft {
  const base = { key: "result", title: "Check the new model" };
  if (deletions.some((d) => d.status === "completed") && derivedVersions > 0) {
    return { ...base, state: "done", detail: "The unlearned model passed verification and is now active.", action: { label: actionLabel, href } };
  }
  return { ...base, state: "waiting", detail: "Only a version that passes verification is promoted." };
}

export interface PlatformJourneyInput {
  jobs: readonly JobLike[];
  hasActiveModel: boolean;
  /** Model versions created by unlearning (they have a parent version). */
  derivedVersions: number;
  invitations: readonly InviteLike[];
  deletions: readonly DeletionLike[];
  now: number;
}

export function platformJourney(input: PlatformJourneyInput): JourneyStep[] {
  const { jobs, deletions } = input;
  const hospitalInvites = input.invitations.filter((i) => i.role === "hospital_admin");
  const accepted = hospitalInvites.filter((i) => i.used_at !== null).length;
  const open = hospitalInvites.filter((i) => i.used_at === null && Date.parse(i.expires_at) > input.now).length;
  const submitted = deletions.filter((d) => d.status === "submitted").length;
  const requested = deletions.filter((d) => AFTER_SUBMIT.includes(d.status));
  const drafts = deletions.filter((d) => d.status === "draft").length;

  const invite: Draft =
    accepted > 0
      ? { key: "invite", title: "Invite a hospital admin", state: "done", detail: `${accepted} hospital admin account${accepted === 1 ? "" : "s"} created.`, action: { label: "People and access", href: "/app/admin" } }
      : open > 0
        ? {
            key: "invite",
            title: "Invite a hospital admin",
            state: "waiting",
            detail: "Link created, not used yet. Send it, or open it yourself in a private window.",
            action: { label: "People and access", href: "/app/admin" },
          }
        : {
            key: "invite",
            title: "Invite a hospital admin",
            state: "todo",
            detail: "Only a hospital's own admin can ask to remove its data. Create an invitation link.",
            action: { label: "Invite someone", href: "/app/admin#invite" },
          };

  const request: Draft =
    requested.length > 0
      ? { key: "request", title: "A hospital requests deletion", state: "done", detail: `${requested.length} request${requested.length === 1 ? "" : "s"} submitted so far.` }
      : {
          key: "request",
          title: "A hospital requests deletion",
          state: "waiting",
          detail:
            drafts > 0
              ? "A hospital admin drafted a request but has not submitted it yet."
              : "The hospital admin does this from their own account: Deletions, then New request.",
        };

  const approve: Draft =
    submitted > 0
      ? {
          key: "approve",
          title: "Approve the request",
          state: "todo",
          detail: `${submitted} request${submitted === 1 ? " is" : "s are"} waiting. Approving asks for your password and code, then unlearning starts.`,
          action: { label: submitted === 1 ? "Review the request" : `Review ${submitted} requests`, href: "/app/deletions" },
        }
      : deletions.some((d) => APPROVED.includes(d.status))
        ? { key: "approve", title: "Approve the request", state: "done", detail: "Approved by a different person than the one who asked (four-eyes rule)." }
        : { key: "approve", title: "Approve the request", state: "waiting", detail: "Submitted requests appear here for a platform admin to approve or reject." };

  return finish([
    trainingStep(jobs, input.hasActiveModel, true),
    invite,
    request,
    approve,
    unlearningStep(deletions, jobs),
    resultStep(deletions, input.derivedVersions, "/app/models", "View model versions"),
  ]);
}

export interface HospitalJourneyInput {
  jobs: readonly JobLike[];
  hasActiveModel: boolean;
  derivedVersions: number;
  /** This hospital's own requests (the API returns only those). */
  deletions: readonly DeletionLike[];
}

export function hospitalJourney(input: HospitalJourneyInput): JourneyStep[] {
  const { deletions } = input;
  const latest = newest(deletions);
  const status = latest?.status;

  const create: Draft = latest
    ? { key: "create", title: "Create a deletion request", state: "done", detail: "Your request is recorded with its reason." }
    : input.hasActiveModel
      ? {
          key: "create",
          title: "Create a deletion request",
          state: "todo",
          detail: "Ask for your hospital's data to be removed. It starts as a draft.",
          action: { label: "New deletion request", href: "/app/deletions" },
        }
      : { key: "create", title: "Create a deletion request", state: "waiting", detail: "Possible once a trained model is active." };

  const submit: Draft =
    status === "draft"
      ? {
          key: "submit",
          title: "Submit it",
          state: "todo",
          detail: "Send it to a platform admin. It asks for your password and code again.",
          action: { label: "Submit the request", href: "/app/deletions" },
        }
      : status && AFTER_SUBMIT.includes(status)
        ? { key: "submit", title: "Submit it", state: "done", detail: "Submitted for approval." }
        : { key: "submit", title: "Submit it", state: "waiting", detail: "After creating the draft, submit it with a fresh identity check." };

  const approval: Draft =
    status === "submitted"
      ? { key: "approve", title: "A platform admin approves", state: "waiting", detail: "Waiting for a platform admin to approve or reject it." }
      : status === "rejected"
        ? { key: "approve", title: "A platform admin approves", state: "failed", detail: "It was rejected; the reason is on the request. You can create a new one.", action: { label: "See the decision", href: "/app/deletions" } }
        : status && APPROVED.includes(status)
          ? { key: "approve", title: "A platform admin approves", state: "done", detail: "Approved. Unlearning was queued." }
          : { key: "approve", title: "A platform admin approves", state: "waiting", detail: "A platform admin reviews submitted requests." };

  return finish([
    trainingStep(input.jobs, input.hasActiveModel, false),
    create,
    submit,
    approval,
    unlearningStep(deletions, input.jobs),
    resultStep(deletions, input.derivedVersions, "/app/models", "View model versions"),
  ]);
}

/** The step to do or watch next: the first one that is not done. */
export function nextStep(steps: readonly JourneyStep[]): JourneyStep | null {
  return steps.find((s) => s.state !== "done") ?? null;
}
