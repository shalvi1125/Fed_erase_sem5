"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { Component, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { RetryRun } from "@/components/app/retry-run";
import { StatusPill } from "@/components/app/ui";
import { Controls } from "@/components/theater/controls";
import {
  FederationPanel,
  InfluencePanel,
  LadderPanel,
  PanelFrame,
  PolicyPanel,
  ReferencePanel,
  RepairPanel,
  RequestPanel,
  ResultPanel,
  RollbackPanel,
  SubtractPanel,
  VerifyPanel,
} from "@/components/theater/panels";
import { Stepper } from "@/components/theater/stepper";
import { Waffle } from "@/components/theater/waffle";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { api, call } from "@/lib/api/client";
import { useReducedMotion, useSession, useWebGLSupport } from "@/lib/hooks";
import { canDecideDeletion } from "@/lib/roles";
import { currentPhase, layoutOf, type PhaseItem, phaseItems, sceneOf, shortLabel } from "@/lib/theater/derive";
import type { TheaterState } from "@/lib/theater/reducer";
import type { Snapshot, TimelineEntry } from "@/lib/theater/timeline";
import { currentJobStatus, useTheater } from "@/lib/theater/use-theater";
import { seriesColors } from "@/lib/tokens";

const TheaterScene = dynamic(() => import("./scene"), { ssr: false, loading: () => null });

/** If WebGL fails at runtime, fall back to the 2D grid. */
class SceneBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onError();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** What the page is waiting for while a job runs (a description of the next real event, never progress). */
function waitingFor(state: TheaterState): string {
  if (!state.started) return state.queued ? "Queued; waiting for the job runner to start it…" : "Waiting for the job's first event…";
  if (!state.baseline) {
    const round = state.reference.rounds.at(-1);
    return round
      ? `Retraining the reference without the hospital: round ${round.round} of ${round.lastRound ?? "?"} is running…`
      : "Preparing the federation and the retrained reference (for verification only)…";
  }
  return "Waiting for the next event from the job…";
}

interface PanelEntry {
  id: string;
  order: number;
  node: ReactNode;
}

const seqOf = (...values: (number | null | undefined)[]) => Math.max(-1, ...values.map((v) => v ?? -1));

/** One panel per phase that happened, newest first (a panel moves up when its phase gets a new event). */
function panelsOf(
  state: TheaterState,
  snapshot: Snapshot,
  extra: { layout: ReturnType<typeof layoutOf>; colors: string[]; round: number | null; onRound: (r: number | null) => void; onOpenReport: () => void },
): PanelEntry[] {
  const list: PanelEntry[] = [{ id: "federation", order: -3, node: <FederationPanel snapshot={snapshot} layout={extra.layout} colors={extra.colors} /> }];
  if (state.workflow.created || state.queued || state.started) {
    list.push({ id: "request", order: seqOf(state.queued?.seq, state.started?.seq), node: <RequestPanel state={state} snapshot={snapshot} /> });
  }
  if (state.reference.rounds.length || state.reference.ready || state.baseline) {
    list.push({
      id: "reference",
      order: seqOf(state.reference.rounds.at(-1)?.seq, state.reference.ready?.seq, state.baseline?.seq),
      node: <ReferencePanel state={state} />,
    });
  }
  for (const a of state.attempts) {
    const n = a.index;
    list.push({ id: `policy-${n}`, order: seqOf(a.decided.seq), node: <PolicyPanel attempt={a} /> });
    if (a.influence) {
      list.push({
        id: `influence-${n}`,
        order: seqOf(a.influence.seq),
        node: <InfluencePanel attempt={a} snapshot={snapshot} round={extra.round} onRound={extra.onRound} />,
      });
    }
    if (a.steps.length) list.push({ id: `subtract-${n}`, order: seqOf(a.steps.at(-1)?.seq), node: <SubtractPanel attempt={a} state={state} /> });
    if (a.repairs.length) list.push({ id: `repair-${n}`, order: seqOf(a.repairs.at(-1)?.seq), node: <RepairPanel attempt={a} state={state} /> });
    if (a.rollbacks.length) list.push({ id: `rollback-${n}`, order: seqOf(a.rollbacks.at(-1)?.seq), node: <RollbackPanel attempt={a} /> });
    if (a.version || a.verification) {
      list.push({ id: `verify-${n}`, order: seqOf(a.verification?.seq, a.version?.seq), node: <VerifyPanel attempt={a} /> });
    }
  }
  if (state.escalations.length) list.push({ id: "ladder", order: seqOf(state.escalations.at(-1)?.seq), node: <LadderPanel state={state} /> });
  if (state.finished) {
    list.push({ id: "result", order: seqOf(state.finished.seq), node: <ResultPanel state={state} snapshot={snapshot} onOpenReport={extra.onOpenReport} /> });
  }
  return list.map((entry, i) => ({ entry, i })).sort((a, b) => b.entry.order - a.entry.order || b.i - a.i).map(({ entry }) => entry);
}

/** Timeline index (playhead) right after the entry a stepper item stands for. */
function positionOf(item: PhaseItem, timeline: readonly TimelineEntry[]): number | null {
  const index = item.seq !== null ? timeline.findIndex((e) => e.seq === item.seq) : timeline.findIndex((e) => e.type === `workflow.${item.id}`);
  return index < 0 ? null : index + 1;
}

function ReportViewer({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let active = true;
    call((headers) => api.GET("/jobs/{job_id}/report", { params: { path: { job_id: jobId } }, headers, parseAs: "text" }))
      .then((text) => active && setHtml(String(text)))
      .catch((e: unknown) => active && setError(e));
    return () => {
      active = false;
    };
  }, [jobId]);
  return (
    <PanelFrame eyebrow="Run report" title="The job's HTML report (rendered from its results file)">
      <button type="button" onClick={onClose} className="mb-3 text-[12.5px] text-glow-300 hover:text-glow-100">
        Close the report
      </button>
      {error ? (
        <ErrorState error={error} />
      ) : html === null ? (
        <LoadingState rows={4} label="Loading the report" />
      ) : (
        // No scripts, no same-origin access: the report is static HTML.
        <iframe title="Unlearning run report" sandbox="" srcDoc={html} className="h-[70vh] w-full rounded-xl border border-line bg-white" />
      )}
    </PanelFrame>
  );
}

/**
 * What happens next for this request: a crashed or interrupted run can be run again
 * (the approval stands); a run that was already run again links to the newer attempt.
 */
function NextAttempt({ snapshot }: { snapshot: Snapshot }) {
  const session = useSession();
  const role = session.status === "authenticated" ? session.user.role : "";
  const workflow = snapshot.workflow;
  if (!workflow) return null;
  if (workflow.can_retry) {
    return (
      <section data-next-attempt="retry" className="glass mb-4 flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-glass)] p-4">
        <div className="max-w-[62ch]">
          <p className="text-[14px] text-text">This run stopped before it could make a new model, so nothing changed.</p>
          <p className="mt-1 text-[13px] text-text-muted">
            {canDecideDeletion(role)
              ? "It was a technical failure, not a verdict: the approval still stands, so you can run it again on the same model. It asks for your password and code first."
              : "It was a technical failure, not a verdict. A platform admin can run it again; the hospital doesn't need to ask again."}
          </p>
        </div>
        {canDecideDeletion(role) ? <RetryRun requestId={workflow.request_id} /> : null}
      </section>
    );
  }
  if (workflow.latest_job_id && workflow.latest_job_id !== snapshot.job.id) {
    return (
      <section data-next-attempt="newer" className="glass mb-4 flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-glass)] p-4">
        <p className="text-[14px] text-text">This request was run again after this attempt.</p>
        <Link href={`/unlearning/${workflow.latest_job_id}`} className="text-[13px] text-glow-300 hover:text-glow-100">
          Open the latest run →
        </Link>
      </section>
    );
  }
  return null;
}

export function Theater({ jobId }: { jobId: string }) {
  const model = useTheater(jobId);
  const { snapshot, state, timeline } = model;
  const colors = useMemo(() => seriesColors(), []);
  const reduced = useReducedMotion();
  const webgl = useWebGLSupport();
  const [prefer2d, setPrefer2d] = useState(false);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [sceneReady, setSceneReady] = useState(false);
  const [round, setRound] = useState<number | null>(null);
  const [report, setReport] = useState(false);
  const stepperBox = useRef<HTMLDivElement>(null);

  const layout = useMemo(() => (snapshot.data ? layoutOf(snapshot.data) : null), [snapshot.data]);
  const scene = useMemo(() => (layout ? sceneOf(state, layout) : null), [state, layout]);
  const items = useMemo(() => phaseItems(state), [state]);
  const phase = currentPhase(state);
  const view: "3d" | "2d" = reduced || webgl === false || sceneFailed || prefer2d ? "2d" : "3d";

  // Keep the newest step in view inside the stepper's own scroll box.
  useEffect(() => {
    const box = stepperBox.current;
    const current = box?.querySelector<HTMLElement>('[aria-current="step"]');
    if (box && current) box.scrollTop = current.offsetTop - box.clientHeight / 2;
  }, [items.length]);

  if (snapshot.isPending) return <LoadingState rows={6} label="Loading the Theater" />;
  if (snapshot.isError) return <ErrorState error={snapshot.error} onRetry={() => void snapshot.refetch()} title="Couldn't load this unlearning job" />;
  if (model.eventsError) return <ErrorState error={model.eventsError} title="Couldn't load the job's events" />;
  if (!layout || !scene) return null;
  const data = snapshot.data;
  const target = layout.participants.find((p) => p.is_target);
  const panels = panelsOf(state, data, { layout, colors, round, onRound: setRound, onOpenReport: () => setReport(true) });

  return (
    <div
      data-theater
      data-mode={model.mode}
      data-position={model.position}
      data-last-seq={state.lastSeq}
      data-total={timeline.length}
      data-phase={phase}
      data-fingerprint={model.fingerprint}
      data-dissolved={scene.dissolved}
      data-lit={scene.lit}
      data-view={view}
    >
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <Link href="/app/jobs" className="text-[12.5px] text-text-muted hover:text-text">
            ← Jobs
          </Link>
          <h1 className="mt-2 text-[clamp(28px,4vw,40px)] leading-none font-normal tracking-[-0.035em]">
            Unlearning <span className="accent text-glow-100">Theater</span>
          </h1>
          <p className="mt-2 text-[13px] text-text-muted">
            Job <span className="font-mono">{data.job.id.slice(0, 8)}</span>
            {target ? ` · ${shortLabel(target.label)} withdraws its data` : ""} · every frame comes from a recorded event or database record
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusPill status={currentJobStatus(data.job.status, model.events)} />
          {view === "2d" && !reduced && webgl !== false && !sceneFailed ? (
            <button type="button" className="rounded-full border border-line-strong px-3 py-1 text-[12.5px] hover:border-glow-300/70" onClick={() => setPrefer2d(false)}>
              3D view
            </button>
          ) : view === "3d" ? (
            <button type="button" className="rounded-full border border-line-strong px-3 py-1 text-[12.5px] hover:border-glow-300/70" onClick={() => setPrefer2d(true)}>
              2D view
            </button>
          ) : null}
        </div>
      </header>

      <NextAttempt snapshot={data} />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="glass relative min-h-[300px] overflow-hidden rounded-[var(--radius-glass)]" data-scene={view}>
          {view === "3d" ? (
            <div className="h-[clamp(320px,46vw,460px)]">
              {/* Fades in once its first frames are drawn, instead of popping in. */}
              <div className={`h-full transition-opacity duration-700 ease-out ${sceneReady ? "opacity-100" : "opacity-0"}`}>
                <SceneBoundary onError={() => setSceneFailed(true)}>
                  <TheaterScene layout={layout} colors={colors} scene={scene} round={round} onReady={() => setSceneReady(true)} />
                </SceneBoundary>
              </div>
              {!sceneReady ? <p className="absolute inset-0 grid place-items-center text-[12px] text-text-dim">Loading the 3D view…</p> : null}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center p-6 pt-16">
              <Waffle layout={layout} colors={colors} scene={scene} round={round} />
            </div>
          )}
          <div className="pointer-events-none absolute top-4 left-4 max-w-[70%]">
            <p className="text-[11px] tracking-wide text-text-dim uppercase">Global model · 100 cubes = measured influence</p>
            <p className="mt-0.5 text-[14px] text-text" data-model-kind={scene.model.kind}>
              {scene.model.caption}
            </p>
            {target && scene.dissolved > 0 ? (
              <p className="text-[12px] text-text-muted">
                {scene.dissolved} of {shortLabel(target.label)}&rsquo;s {layout.targetCells} cubes removed
              </p>
            ) : null}
          </div>
          {view === "3d" ? (
            <ul className="pointer-events-none absolute bottom-3 left-4 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-text-muted">
              {layout.participants.map((p, i) => (
                <li key={p.key} className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-[2px]" style={{ background: colors[i % colors.length] }} aria-hidden />
                  {shortLabel(p.label)} {(p.influence_share * 100).toFixed(1)}%
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div ref={stepperBox} className="glass max-h-[clamp(320px,46vw,460px)] overflow-y-auto rounded-[var(--radius-glass)] p-2">
          <Stepper
            items={items}
            running={model.mode === "live" && !model.finished}
            waitingFor={waitingFor(state)}
            onSelect={(item) => {
              const at = positionOf(item, timeline);
              if (at !== null) model.seek(at);
            }}
          />
        </div>
      </div>

      <div className="mt-4">
        <Controls model={model} />
      </div>
      {state.unknown > 0 ? (
        <p className="mt-2 text-[12px] text-text-dim">
          {state.unknown} event{state.unknown === 1 ? "" : "s"} of a type this page does not know were listed in the history but not animated.
        </p>
      ) : null}

      <div className="mt-6 space-y-4">
        {report ? <ReportViewer jobId={jobId} onClose={() => setReport(false)} /> : null}
        {panels.map((panel) => (
          <div key={panel.id} data-panel={panel.id}>
            {panel.node}
          </div>
        ))}
      </div>

      <footer className="mt-10 border-t border-line pt-5 text-center">
        <p className="text-[14px] text-text">Approximate unlearning: measured, not proven.</p>
        <p className="mt-1 text-[12px] text-text-dim">
          Forgetting, utility, distance to a retrained reference and cost are measured on a simulated federation of public, de-identified
          MedMNIST partitions. None of this is a proof that the data&rsquo;s influence is gone.
        </p>
      </footer>
    </div>
  );
}
