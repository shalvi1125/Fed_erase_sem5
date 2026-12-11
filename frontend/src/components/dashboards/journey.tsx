"use client";

import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, LayoutGroup, MotionConfig, motion, useReducedMotion } from "framer-motion";
import { type ReactNode, type SVGProps, useState } from "react";

import { Panel } from "@/components/app/ui";
import { activeModel } from "@/components/dashboards/shared";
import { ButtonLink } from "@/components/ui/button";
import { Alert, ArrowRight, Check, Cog, Cube, FileMinus, Hospital, Network, Play, Send, Shield, User, UserPlus } from "@/components/ui/icons";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { api, call } from "@/lib/api/client";
import { type JourneyStep, type StepActor, type StepIcon, type StepState, hospitalJourney, nextStep, platformJourney } from "@/lib/journey";

type Viewer = "platform_admin" | "hospital_admin";
type Icon = (props: SVGProps<SVGSVGElement> & { size?: number }) => ReactNode;

const ICON: Record<StepIcon, Icon> = { train: Network, invite: UserPlus, request: FileMinus, submit: Send, approve: Shield, watch: Play, result: Cube };

const STATE_LABEL: Record<StepState, string> = { done: "Done", active: "In progress", todo: "To do", waiting: "Waiting", failed: "Needs attention" };

function actorLabel(actor: StepActor, viewer: Viewer): string {
  if (actor === "system") return "Automatic";
  if (actor === viewer) return "You";
  return actor === "hospital_admin" ? "Hospital admin" : "Platform admin";
}

const ACTOR_ICON: Record<StepActor, Icon> = { platform_admin: User, hospital_admin: Hospital, system: Cog };

/** What a step's state is called where it is the one to do now. */
function stateLabel(step: JourneyStep, current: boolean): string {
  if (current && step.state === "todo") return "Next";
  return STATE_LABEL[step.state];
}

function nodeTone(state: StepState, current: boolean): string {
  if (state === "done") return "border-success/50 bg-success/10 text-success";
  if (state === "failed") return "border-danger/60 bg-danger/10 text-danger";
  if (state === "active" || (current && state === "todo")) {
    return "border-glow-300/80 bg-blue-700/30 text-glow-100 shadow-[0_0_24px_rgb(79_139_255/0.45)]";
  }
  if (current && state === "waiting") return "border-warning/50 bg-warning/10 text-warning";
  if (state === "todo") return "border-line-strong bg-ink-900/60 text-text-muted";
  return "border-line bg-ink-900/40 text-text-dim";
}

const pulseColor = (state: StepState) => (state === "waiting" ? "border-warning/70" : state === "failed" ? "border-danger/70" : "border-glow-300");

type LinkState = "done" | "flow" | "idle";

/** Steps are numbered from 1; animation delays count from 0. */
const index = (n: number) => n - 1;

/** The connector from step i to step i + 1: filled behind finished work, flowing into the step to do now. */
function linkState(steps: JourneyStep[], i: number, next: JourneyStep | null): LinkState {
  const from = steps[i]!;
  const to = steps[i + 1]!;
  if (from.state !== "done") return "idle";
  if (to.state === "done") return "done";
  return to === next ? "flow" : "idle";
}

const FILL: Record<LinkState, string> = {
  done: "linear-gradient(var(--dir), rgb(92 242 181 / 0.75), rgb(92 242 181 / 0.45))",
  flow: "linear-gradient(var(--dir), rgb(92 242 181 / 0.7), var(--color-glow-300))",
  idle: "none",
};

function Connector({ link, at, vertical, still }: { link: LinkState; at: number; vertical: boolean; still: boolean }) {
  const filled = link !== "idle";
  const place = vertical
    ? "left-[27px] top-[62px] bottom-[4px] w-[2px] md:hidden"
    : "hidden md:block top-[59px] left-[calc(50%+34px)] right-[calc(-50%+34px)] h-[2px]";
  return (
    <span aria-hidden className={`pointer-events-none absolute ${place}`}>
      <span className={`absolute inset-0 ${vertical ? "border-l-2" : "border-t-2"} border-dashed border-line`} />
      <motion.span
        className="absolute inset-0 rounded-full"
        style={{ background: FILL[link].replace("var(--dir)", vertical ? "180deg" : "90deg"), originX: 0, originY: 0 }}
        initial={vertical ? { scaleY: 0 } : { scaleX: 0 }}
        animate={vertical ? { scaleY: filled ? 1 : 0 } : { scaleX: filled ? 1 : 0 }}
        transition={{ duration: 0.6, delay: 0.25 + at * 0.12, ease: [0.16, 1, 0.3, 1] }}
      />
      {link === "flow" && !still ? (
        <motion.span
          data-loop="flow"
          className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-glow-100 shadow-[0_0_12px_3px_rgb(111_183_255/0.8)]"
          style={vertical ? { left: "50%" } : { top: "50%" }}
          initial={{ opacity: 0 }}
          animate={vertical ? { top: ["0%", "100%"], opacity: [0, 1, 1, 0] } : { left: ["0%", "100%"], opacity: [0, 1, 1, 0] }}
          transition={{ duration: 1.7, repeat: Infinity, ease: "easeInOut", delay: 0.9 + at * 0.12 }}
        />
      ) : null}
    </span>
  );
}

function NowTag({ className }: { className: string }) {
  return (
    <span className={`rounded-full border border-glow-300/40 bg-blue-700/40 px-2 py-0.5 text-[10.5px] tracking-wider text-glow-100 uppercase ${className}`}>
      Now
    </span>
  );
}

function Node({
  n,
  total,
  step,
  viewer,
  current,
  selected,
  still,
  onSelect,
}: {
  n: number;
  total: number;
  step: JourneyStep;
  viewer: Viewer;
  current: boolean;
  selected: boolean;
  still: boolean;
  onSelect: () => void;
}) {
  const StepGlyph = ICON[step.icon];
  const ActorGlyph = ACTOR_ICON[step.actor];
  const actor = actorLabel(step.actor, viewer);
  const dim = step.state === "waiting" && !current;
  return (
    <motion.div
      className="flex items-start gap-3 md:flex-col md:items-center md:gap-2 md:text-center"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, delay: index(n) * 0.12, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className="relative shrink-0">
        {current ? <NowTag className="absolute -top-7 left-1/2 hidden -translate-x-1/2 md:block" /> : null}
        <motion.button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          aria-label={`Step ${n} of ${total}: ${step.title}. ${stateLabel(step, current)}. ${actor}.`}
          title={step.title}
          whileHover={{ scale: 1.07 }}
          whileTap={{ scale: 0.96 }}
          className={`relative flex h-14 w-14 cursor-pointer items-center justify-center rounded-full border transition-colors ${nodeTone(step.state, current)}`}
        >
          {selected ? (
            <motion.span layoutId="journey-selected" aria-hidden className="absolute -inset-[5px] rounded-full border border-glow-300/70" transition={{ type: "spring", stiffness: 380, damping: 32 }} />
          ) : null}
          {current && !still && step.state !== "active" ? (
            <motion.span
              aria-hidden
              data-loop="pulse"
              className={`absolute inset-0 rounded-full border ${pulseColor(step.state)}`}
              animate={{ scale: [1, 1.5], opacity: [0.7, 0] }}
              transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }}
            />
          ) : null}
          {step.state === "active" && !still ? (
            <motion.span
              aria-hidden
              data-loop="spin"
              className="absolute -inset-[3px] rounded-full border-2 border-dashed border-glow-300/70"
              animate={{ rotate: 360 }}
              transition={{ duration: 7, repeat: Infinity, ease: "linear" }}
            />
          ) : null}
          <StepGlyph size={22} />
          {step.state === "done" || step.state === "failed" ? (
            <motion.span
              aria-hidden
              className={`absolute -right-1 -bottom-1 flex h-5 w-5 items-center justify-center rounded-full text-ink-900 ${step.state === "done" ? "bg-success" : "bg-danger"}`}
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ type: "spring", stiffness: 500, damping: 22, delay: 0.35 + index(n) * 0.12 }}
            >
              {step.state === "done" ? <Check size={12} strokeWidth={2.6} /> : <Alert size={11} strokeWidth={2.4} />}
            </motion.span>
          ) : null}
        </motion.button>
      </div>
      <div className="min-w-0 pt-1.5 md:pt-0">
        <p className={`flex items-center gap-2 text-[13.5px] leading-tight md:justify-center ${dim ? "text-text-muted" : "text-text"}`}>
          {step.short}
          {current ? <NowTag className="md:hidden" /> : null}
        </p>
        <p className="mt-1 flex items-center gap-1 text-[11.5px] text-text-dim md:justify-center">
          <ActorGlyph size={12} />
          {actor}
        </p>
      </div>
    </motion.div>
  );
}

function StepDetail({ n, step, viewer, current }: { n: number; step: JourneyStep; viewer: Viewer; current: boolean }) {
  const StepGlyph = ICON[step.icon];
  return (
    <div className="flex flex-wrap items-center gap-4">
      <span aria-hidden className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border ${nodeTone(step.state, current)}`}>
        <StepGlyph size={20} />
      </span>
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-[11.5px] tracking-wider text-text-dim uppercase">
          Step {n} · {stateLabel(step, current)} · {actorLabel(step.actor, viewer)}
        </p>
        <p className="mt-0.5 text-[15px] text-text">{step.title}</p>
        <p className="mt-0.5 text-[13px] leading-relaxed text-text-muted">{step.detail}</p>
      </div>
      {step.action ? (
        <ButtonLink href={step.action.href} size="sm" variant={current ? "primary" : "ghost"}>
          {step.action.label} <ArrowRight size={14} />
        </ButtonLink>
      ) : null}
    </div>
  );
}

function CycleComplete({ steps }: { steps: JourneyStep[] }) {
  const links = steps.filter((s) => s.key === "watch" || s.key === "result").flatMap((s) => (s.action ? [s.action] : []));
  return (
    <div className="flex flex-wrap items-center gap-4">
      <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-success/50 bg-success/10 text-success">
        <Check size={22} />
      </span>
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-[15px] text-success">The full cycle is complete.</p>
        <p className="mt-0.5 text-[13px] text-text-muted">A new deletion request starts it again.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {links.map((link, i) => (
          <ButtonLink key={link.href} href={link.href} size="sm" variant={i === 0 ? "primary" : "ghost"}>
            {link.label} <ArrowRight size={14} />
          </ButtonLink>
        ))}
      </div>
    </div>
  );
}

function Progress({ done, total }: { done: number; total: number }) {
  return (
    <div
      role="progressbar"
      aria-label="Cycle progress"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      aria-valuetext={`${done} of ${total} steps done`}
      className="flex items-center gap-2.5 text-[12px] text-text-dim"
    >
      <span aria-hidden>
        {done} of {total} done
      </span>
      <span aria-hidden className="h-1.5 w-24 overflow-hidden rounded-full bg-line">
        <motion.span
          className="block h-full rounded-full bg-success/80"
          initial={{ width: 0 }}
          animate={{ width: `${(done / total) * 100}%` }}
          transition={{ duration: 0.9, delay: 0.2, ease: [0.16, 1, 0.3, 1] }}
        />
      </span>
    </div>
  );
}

/**
 * The cycle as an animated flowchart: one icon node per step, connectors filled
 * behind finished work and flowing into the step to do now. Only the selected step's
 * sentence and button are shown (the next step unless another one is clicked).
 */
export function JourneyFlow({ steps, viewer, footnote }: { steps: JourneyStep[]; viewer: Viewer; footnote?: ReactNode }) {
  const still = useReducedMotion() ?? false;
  const next = nextStep(steps);
  const [picked, setPicked] = useState<string | null>(null);
  const shown = steps.find((s) => s.key === picked) ?? next;
  const shownIndex = shown ? steps.indexOf(shown) + 1 : 0;
  const done = steps.filter((s) => s.state === "done").length;
  return (
    <MotionConfig reducedMotion="user">
      <Panel
        title="What to do next"
        description="Train, request, approve, unlearn, check. Live from the platform; select a step for details."
        actions={<Progress done={done} total={steps.length} />}
      >
        <LayoutGroup id={`journey-${viewer}`}>
          <ol className="grid grid-cols-1 md:grid-cols-6">
            {steps.map((step, i) => (
              <li key={step.key} className="relative pb-6 md:pt-8 md:pb-0">
                <Node
                  n={i + 1}
                  total={steps.length}
                  step={step}
                  viewer={viewer}
                  current={step === next}
                  selected={step === shown}
                  still={still}
                  onSelect={() => setPicked(step.key === picked ? null : step.key)}
                />
                {i < steps.length - 1 ? (
                  <>
                    <Connector link={linkState(steps, i, next)} at={i} vertical={false} still={still} />
                    <Connector link={linkState(steps, i, next)} at={i} vertical still={still} />
                  </>
                ) : null}
              </li>
            ))}
          </ol>
        </LayoutGroup>
        <div aria-live="polite" className="mt-2 overflow-hidden rounded-2xl border border-glow-300/25 bg-blue-700/10 px-4 py-3.5 md:mt-6">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={shown?.key ?? "complete"}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: "easeOut" }}
            >
              {shown ? <StepDetail n={shownIndex} step={shown} viewer={viewer} current={shown === next} /> : <CycleComplete steps={steps} />}
            </motion.div>
          </AnimatePresence>
        </div>
        {picked !== null && shown !== next ? (
          <button type="button" onClick={() => setPicked(null)} className="mt-2 text-[12.5px] text-glow-300 hover:text-glow-100">
            {next ? `Back to the next step (${next.short})` : "Back to the summary"}
          </button>
        ) : null}
        {footnote ? <p className="mt-4 text-[12px] leading-relaxed text-text-dim">{footnote}</p> : null}
      </Panel>
    </MotionConfig>
  );
}

interface Loadable {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}

function Gate({ queries, children }: { queries: Loadable[]; children: () => ReactNode }) {
  const failed = queries.find((q) => q.isError);
  if (failed) {
    return (
      <Panel title="What to do next">
        <ErrorState error={failed.error} onRetry={() => queries.forEach((q) => void q.refetch())} />
      </Panel>
    );
  }
  if (queries.some((q) => q.isPending)) {
    return (
      <Panel title="What to do next">
        <LoadingState rows={2} />
      </Panel>
    );
  }
  return <>{children()}</>;
}

function useCycleData() {
  const jobs = useQuery({
    queryKey: ["jobs", { limit: 20 }],
    queryFn: () => call((headers) => api.GET("/jobs", { params: { query: { limit: 20 } }, headers })),
    refetchInterval: 10_000,
  });
  const model = useQuery({ queryKey: ["models", "active"], queryFn: activeModel, refetchInterval: 30_000 });
  const versions = useQuery({ queryKey: ["models", "versions"], queryFn: () => call((headers) => api.GET("/models/versions", { headers })), refetchInterval: 30_000 });
  const deletions = useQuery({ queryKey: ["deletions"], queryFn: () => call((headers) => api.GET("/deletion-requests", { headers })), refetchInterval: 15_000 });
  return { jobs, model, versions, deletions };
}

/** Platform admin: the full cycle, with what they do and what hospital admins do. */
export function PlatformJourney() {
  const { jobs, model, versions, deletions } = useCycleData();
  const invitations = useQuery({ queryKey: ["admin", "invitations"], queryFn: () => call((headers) => api.GET("/admin/invitations", { headers })) });
  return (
    <Gate queries={[jobs, model, versions, deletions, invitations]}>
      {() => (
        <JourneyFlow
          viewer="platform_admin"
          steps={platformJourney({
            jobs: jobs.data ?? [],
            hasActiveModel: model.data != null,
            derivedVersions: (versions.data ?? []).filter((v) => v.parent_version !== null).length,
            invitations: invitations.data ?? [],
            deletions: deletions.data ?? [],
            activeTrainingJobId: model.data?.training_job_id ?? null,
            now: invitations.dataUpdatedAt,
          })}
          footnote="Trying both roles on one computer? A browser holds one signed-in account, so open the hospital admin's account in a private window."
        />
      )}
    </Gate>
  );
}

/** Hospital admin: request a deletion for my hospital and follow it to the result. */
export function HospitalJourney() {
  const { jobs, model, versions, deletions } = useCycleData();
  return (
    <Gate queries={[jobs, model, versions, deletions]}>
      {() => (
        <JourneyFlow
          viewer="hospital_admin"
          steps={hospitalJourney({
            jobs: jobs.data ?? [],
            hasActiveModel: model.data != null,
            derivedVersions: (versions.data ?? []).filter((v) => v.parent_version !== null).length,
            deletions: deletions.data ?? [],
            activeTrainingJobId: model.data?.training_job_id ?? null,
          })}
          footnote="You see only your hospital's records. Unlearning is approximate: it is measured against a model retrained without your data."
        />
      )}
    </Gate>
  );
}
