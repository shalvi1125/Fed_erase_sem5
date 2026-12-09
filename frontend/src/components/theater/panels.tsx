"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { describeCost, formatBytes, points, readOutcome } from "@/components/app/outcome";
import { StatusPill, percent } from "@/components/app/ui";
import { Gauge, LineChart, type ChartPoint } from "@/components/theater/charts";
import { Check } from "@/components/ui/icons";
import type { Layout } from "@/lib/theater/derive";
import { ladderOf, subtractedFraction } from "@/lib/theater/derive";
import type { Attempt, TheaterState } from "@/lib/theater/reducer";
import type { Snapshot } from "@/lib/theater/timeline";

const time = (ts: string | null | undefined) => (ts ? new Date(ts).toLocaleTimeString() : "—");
const dateTime = (ts: string | null | undefined) => (ts ? new Date(ts).toLocaleString() : "—");
const fixed = (v: number | null | undefined, digits = 3) => (typeof v === "number" ? v.toFixed(digits) : "—");

export function PanelFrame({ title, eyebrow, children, at }: { title: string; eyebrow?: string; at?: string | null; children: ReactNode }) {
  return (
    <section className="glass rounded-[var(--radius-glass)] p-5" aria-label={title}>
      <header className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          {eyebrow ? <p className="text-[11px] tracking-wide text-text-dim uppercase">{eyebrow}</p> : null}
          <h2 className="text-[16px] tracking-tight">{title}</h2>
        </div>
        {at ? <time className="font-mono text-[11px] text-text-dim">{dateTime(at)}</time> : null}
      </header>
      {children}
    </section>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[12.5px]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-text-dim">{label}</dt>
          <dd className="text-text-muted">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Legend: one row per hospital, colour + label + measured share (colour is never the only cue). */
export function InfluenceLegend({ layout, colors, measure }: { layout: Layout; colors: string[]; measure: string }) {
  return (
    <div>
      <ul className="space-y-1.5" aria-label="Hospitals and their measured influence">
        {layout.participants.map((p, i) => (
          <li key={p.key} className="flex items-center gap-2.5 text-[12.5px]">
            <span className="h-3 w-3 shrink-0 rounded-[3px]" style={{ background: colors[i % colors.length] }} aria-hidden />
            <span className="min-w-0 flex-1 truncate">
              {p.label}
              {p.is_target ? <span className="text-text-dim"> · withdrawing</span> : null}
              {p.is_viewer && !p.is_target ? <span className="text-text-dim"> · you</span> : null}
            </span>
            <span className="font-mono text-text-muted">{(p.influence_share * 100).toFixed(1)}%</span>
            <span className="w-14 text-right font-mono text-text-dim">{p.cells} cubes</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] leading-relaxed text-text-dim">
        Cube counts are proportional to measured influence: 100 cubes, largest-remainder rounding. Measure: {measure}
      </p>
    </div>
  );
}

export function RequestPanel({ state, snapshot }: { state: TheaterState; snapshot: Snapshot }) {
  const wf = state.workflow;
  return (
    <PanelFrame eyebrow="Request and authorization" title="Who asked, who checked, who approved" at={wf.approved?.ts ?? wf.submitted?.ts ?? wf.created?.ts}>
      {snapshot.workflow ? (
        <Facts
          rows={[
            ["Requested", wf.created ? `${dateTime(wf.created.ts)}${wf.created.by ? ` by ${wf.created.by.email}` : ""}` : "—"],
            ["Reason", wf.created?.reason ?? "—"],
            ["Step-up (submitter)", wf.submitStepUp ? `verified ${dateTime(wf.submitStepUp.ts)}` : "no record before submission"],
            ["Submitted", wf.submitted ? dateTime(wf.submitted.ts) : "not yet"],
            ["Step-up (approver)", wf.decideStepUp ? `verified ${dateTime(wf.decideStepUp.ts)}` : "no record before the decision"],
            ["Approved", wf.approved ? `${dateTime(wf.approved.ts)}${wf.approved.by ? ` by ${wf.approved.by.email} (${wf.approved.by.role.replace("_", " ")})` : ""}` : "not yet"],
            ["Job", state.started ? `started ${dateTime(state.started.ts)}` : state.queued ? `queued ${dateTime(state.queued.ts)}` : "waiting for the job's first event"],
          ]}
        />
      ) : (
        <p className="text-[13px] text-text-muted">This job has no linked deletion request record.</p>
      )}
      <p className="mt-3 text-[11.5px] text-text-dim">
        Step-up times come from the audit log: the latest identity re-check that was still valid when the action was taken.
      </p>
    </PanelFrame>
  );
}

export function ReferencePanel({ state }: { state: TheaterState }) {
  const { reference, baseline } = state;
  const last = reference.rounds.at(-1);
  return (
    <PanelFrame eyebrow="For verification only" title="Retraining a reference without the hospital" at={(baseline ?? reference.ready ?? last)?.ts}>
      <Facts
        rows={[
          ["Progress", reference.ready ? `done (${reference.rounds.length} rounds reported)` : last ? `round ${last.round} of ${last.lastRound ?? "?"} started ${time(last.ts)}` : "—"],
          ["Cost", reference.ready ? describeCost({ ...reference.ready.cost }) : "—"],
          ["Reference test accuracy", percent(baseline?.reference.testAccuracy)],
          ["Original test accuracy", percent(baseline?.original.testAccuracy)],
          ["On the hospital's data", baseline ? `original ${percent(baseline.original.targetAccuracy)} · reference ${percent(baseline.reference.targetAccuracy)}` : "—"],
          ["Original distance to reference", baseline ? `${fixed(baseline.originalDistance)} (every distance ratio is relative to this)` : "—"],
        ]}
      />
      <p className="mt-3 text-[11.5px] text-text-dim">
        The reference is what retraining from scratch without the hospital produces. Candidates are measured against it; it is not the
        unlearned model.
      </p>
    </PanelFrame>
  );
}

const SIGNALS: [keyof NonNullable<Attempt["conditions"]>, string, (v: number) => string][] = [
  ["compute", "Compute (relative)", (v) => v.toFixed(2)],
  ["memoryGb", "Memory", (v) => `${v} GB`],
  ["bandwidthMbps", "Bandwidth", (v) => `${v} Mbps`],
  ["latencyMs", "Latency", (v) => `${v} ms`],
  ["reliability", "Reliability", (v) => v.toFixed(2)],
  ["battery", "Battery", (v) => `${Math.round(v * 100)}%`],
];

export function PolicyPanel({ attempt }: { attempt: Attempt }) {
  const c = attempt.conditions;
  return (
    <PanelFrame eyebrow={`Attempt ${attempt.index} · policy.decided`} title={`Strategy: ${attempt.strategy.replace("_", " ")}`} at={attempt.decided.ts}>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <p className="mb-1.5 text-[11.5px] text-text-dim">Resource signals of the remaining hospitals (simulated profiles)</p>
          {c ? (
            <Facts
              rows={SIGNALS.map(([key, label, format]) => {
                const value = c[key];
                return [label, typeof value === "number" ? format(value) : "not reported"] as [string, ReactNode];
              }).concat([["Hospitals", String(c.clients)]])}
            />
          ) : (
            <p className="text-[12.5px] text-text-muted">No resource signals in this decision.</p>
          )}
        </div>
        <div>
          <p className="mb-1.5 text-[11.5px] text-text-dim">Reason codes (rule-based policy)</p>
          <ul className="flex flex-wrap gap-1.5">
            {attempt.reasonCodes.map((code) => (
              <li key={code} className="rounded-full border border-line-strong bg-ink-900/60 px-2 py-0.5 font-mono text-[11px] text-text-muted">
                {code}
              </li>
            ))}
          </ul>
          <Facts
            rows={[
              ["Repair rounds (max)", attempt.repairRounds ?? "—"],
              ["Compressed uploads", attempt.compress === null ? "—" : attempt.compress ? "yes (float16)" : "no"],
            ]}
          />
        </div>
      </div>
    </PanelFrame>
  );
}

export function InfluencePanel({
  attempt,
  snapshot,
  round,
  onRound,
}: {
  attempt: Attempt;
  snapshot: Snapshot;
  round: number | null;
  onRound: (round: number | null) => void;
}) {
  const influence = attempt.influence;
  const rounds = snapshot.target_rounds;
  const selected = rounds.find((r) => r.round === round) ?? null;
  const index = selected ? rounds.indexOf(selected) : -1;
  return (
    <PanelFrame eyebrow={`Attempt ${attempt.index} · unlearn.influence_loaded`} title="The hospital's stored influence, loaded" at={influence?.ts}>
      <Facts
        rows={[
          ["Recorded updates", influence?.records ?? "—"],
          ["Rounds", influence?.rounds.join(", ") || "—"],
          ["Accumulated update norm", fixed(influence?.accumulatedNorm)],
          ["Stored deltas read", formatBytes(influence?.storageBytes ?? null)],
          ["Layer groups", influence?.layerGroups.length ? influence.layerGroups.length : "not recorded for this job"],
        ]}
      />
      {rounds.length ? (
        <div className="mt-4">
          <label className="flex items-center justify-between text-[12px] text-text-muted" htmlFor="round-scrubber">
            <span>Round scrubber: light up the cubes of one recorded round</span>
            <button type="button" className="text-glow-300 hover:text-glow-100" onClick={() => onRound(null)}>
              All rounds
            </button>
          </label>
          <input
            id="round-scrubber"
            type="range"
            min={0}
            max={rounds.length - 1}
            step={1}
            value={Math.max(0, index)}
            onChange={(event) => onRound(rounds[Number(event.target.value)]?.round ?? null)}
            className="mt-2 w-full accent-[var(--color-series-3)]"
            aria-valuetext={selected ? `round ${selected.round}` : "all rounds"}
          />
          <p className="mt-1 text-[12px] text-text-muted">
            {selected
              ? `Round ${selected.round}: weighted update norm ${fixed(selected.weighted_delta_l2_norm)}, ${selected.num_samples.toLocaleString()} samples, delta ${formatBytes(selected.delta_size_bytes)}${selected.erased_at ? `, erased ${dateTime(selected.erased_at)}` : ""}`
              : `All ${rounds.length} rounds lit. Drag to pick one.`}
          </p>
        </div>
      ) : null}
    </PanelFrame>
  );
}

/** Live distance to the reference and validation accuracy, across this run's steps and rounds. */
export function measurementSeries(state: TheaterState) {
  const distance: ChartPoint[] = [];
  const accuracy: ChartPoint[] = [];
  let floor: number | null = null;
  let target: number | null = null;
  for (const a of state.attempts) {
    for (const s of a.steps) {
      if (s.distanceRatio !== null) distance.push({ label: s.layer, y: s.distanceRatio, ts: s.ts, segment: a.index });
      if (s.valAccuracy !== null) accuracy.push({ label: s.layer, y: s.valAccuracy, ts: s.ts, segment: a.index });
      floor = s.floor ?? floor;
    }
    for (const r of a.repairs) {
      if (r.distanceRatio !== null) distance.push({ label: `repair ${r.round}`, y: r.distanceRatio, ts: r.ts, segment: a.index });
      if (r.valAccuracy !== null) accuracy.push({ label: `repair ${r.round}`, y: r.valAccuracy, ts: r.ts, segment: a.index });
      target = r.recoveryTarget ?? target;
    }
  }
  return { distance, accuracy, floor, target };
}

export function SubtractPanel({ attempt, state }: { attempt: Attempt; state: TheaterState }) {
  const last = attempt.steps.at(-1);
  const removed = subtractedFraction(attempt);
  const threshold = state.baseline?.thresholds.max_distance_ratio;
  const series = measurementSeries(state);
  return (
    <PanelFrame eyebrow={`Attempt ${attempt.index} · unlearn.step`} title="Calibrated subtraction, layer by layer" at={last?.ts}>
      <div className="grid gap-5 lg:grid-cols-[1fr_1.1fr]">
        <div>
          <p className="text-[12px] text-text-dim">Distance to the retrained reference (live)</p>
          <p className="mt-1 text-[34px] leading-none tracking-tight" data-live-distance>
            {last?.distanceRatio !== null && last?.distanceRatio !== undefined ? `${last.distanceRatio.toFixed(3)}×` : "—"}
          </p>
          <p className="mt-1 text-[11.5px] text-text-dim">of the original model&rsquo;s distance (1.000 = no change, 0 = identical to the reference)</p>
          <p className="mt-3 text-[12.5px] text-text-muted">
            {removed === null ? "Per-layer norms were not recorded for this job." : `${(removed * 100).toFixed(1)}% of the hospital's accumulated update energy subtracted so far.`}
          </p>
          <div className="mt-3 max-h-48 overflow-y-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="text-text-dim">
                <tr>
                  <th className="font-normal">Layer group</th>
                  <th className="font-normal">Scale</th>
                  <th className="font-normal">Val. acc.</th>
                  <th className="font-normal">Tries</th>
                </tr>
              </thead>
              <tbody className="text-text-muted">
                {attempt.steps.map((s) => (
                  <tr key={`${s.seq}`}>
                    <td className="font-mono">{s.layer}</td>
                    <td>{s.scale}</td>
                    <td>{percent(s.valAccuracy)}</td>
                    <td>{s.evaluations ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        {series.distance.length ? (
          <LineChart
            title="Distance ratio to the reference"
            description="Measured after every subtraction step and repair round."
            points={series.distance}
            references={typeof threshold === "number" ? [{ y: threshold, label: `pass ≤ ${threshold}` }] : []}
            format={(v) => v.toFixed(2)}
            domain={[0, Math.max(1, ...series.distance.map((p) => p.y))]}
          />
        ) : (
          <p className="text-[12.5px] text-text-muted">This job did not report live distances.</p>
        )}
      </div>
    </PanelFrame>
  );
}

export function RepairPanel({ attempt, state }: { attempt: Attempt; state: TheaterState }) {
  const last = attempt.repairs.at(-1);
  const series = measurementSeries(state);
  const references = [
    ...(series.floor !== null ? [{ y: series.floor, label: "floor" }] : []),
    ...(series.target !== null ? [{ y: series.target, label: "target" }] : []),
  ];
  return (
    <PanelFrame eyebrow={`Attempt ${attempt.index} · repair.round`} title="Repair by the remaining hospitals" at={last?.ts}>
      <div className="grid gap-5 lg:grid-cols-[1fr_1.1fr]">
        <Facts
          rows={[
            ["Rounds run", `${attempt.repairs.length} of at most ${last?.lastRound ?? attempt.repairRounds ?? "?"}`],
            ["Validation accuracy", percent(last?.valAccuracy)],
            ["Recovery target", percent(last?.recoveryTarget)],
            ["Distance ratio", last?.distanceRatio !== null && last?.distanceRatio !== undefined ? last.distanceRatio.toFixed(3) : "—"],
            ["Data used", "remaining hospitals' own data; the withdrawing hospital takes no part"],
          ]}
        />
        {series.accuracy.length ? (
          <LineChart
            title="Validation accuracy (remaining hospitals)"
            description="After each subtraction step, then each repair round."
            points={series.accuracy}
            references={references}
            format={(v) => `${(v * 100).toFixed(1)}%`}
          />
        ) : null}
      </div>
    </PanelFrame>
  );
}

export function RollbackPanel({ attempt }: { attempt: Attempt }) {
  const last = attempt.rollbacks.at(-1);
  const first = attempt.rollbacks[0];
  return (
    <PanelFrame eyebrow={`Attempt ${attempt.index} · rollback.round`} title="Rolling back and retraining without the hospital" at={last?.ts}>
      <Facts
        rows={[
          ["Restored checkpoint", first ? `round ${first.round - 1} (before the hospital's first update)` : "—"],
          ["Retraining", last ? `round ${last.round} of ${last.lastRound ?? "?"} started ${time(last.ts)}` : "—"],
          ["Hospitals", last ? `${last.clients} remaining` : "—"],
        ]}
      />
      <p className="mt-3 text-[11.5px] text-text-dim">Rounds after the restored checkpoint are recomputed from the remaining hospitals only.</p>
    </PanelFrame>
  );
}

const CHECK_FORMAT: Record<string, (v: number) => string> = {
  utility: (v) => `${(v * 100).toFixed(2)} pts`,
  forgetting: (v) => `${(v * 100).toFixed(2)} pts`,
  canary: (v) => `${(v * 100).toFixed(2)} pts`,
  distance: (v) => `${v.toFixed(3)}×`,
};

export function VerifyPanel({ attempt }: { attempt: Attempt }) {
  const v = attempt.verification;
  return (
    <PanelFrame
      eyebrow={`Attempt ${attempt.index} · verify.metrics`}
      title={v ? (v.passed ? `Candidate v${attempt.version?.version ?? "?"} passed verification` : `Candidate v${attempt.version?.version ?? "?"} failed verification`) : "Verifying the candidate"}
      at={v?.ts ?? attempt.version?.ts}
    >
      {v ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {v.checks.map((check) => (
              <Gauge
                key={check.name}
                name={check.name}
                value={check.value}
                threshold={check.threshold}
                passed={check.passed}
                rule={check.rule}
                absolute={check.name === "forgetting"}
                format={CHECK_FORMAT[check.name] ?? ((x) => x.toFixed(3))}
              />
            ))}
          </div>
          <p className="mt-3 text-[12px] text-text-muted">
            Candidate test accuracy {percent(v.testAccuracy)} · on the hospital&rsquo;s data {percent(v.targetAccuracy)}
          </p>
        </>
      ) : (
        <p className="text-[12.5px] text-text-muted">Candidate saved {time(attempt.version?.ts)}; measuring it against the reference.</p>
      )}
    </PanelFrame>
  );
}

export function LadderPanel({ state }: { state: TheaterState }) {
  const ladder = ladderOf(state);
  const last = state.escalations.at(-1);
  return (
    <PanelFrame eyebrow="escalation.triggered" title="Strategy ladder" at={last?.ts}>
      <ol className="flex flex-wrap items-center gap-2" aria-label="Strategies tried, in order">
        {ladder.map((rung, i) => (
          <li key={`${rung.strategy}-${i}`} className="flex items-center gap-2">
            {i > 0 ? <span className="text-text-dim" aria-hidden>→</span> : null}
            <span className="rounded-full border border-line-strong bg-ink-900/60 px-3 py-1 text-[12.5px]">
              {rung.strategy.replace("_", " ")} <StatusPill status={rung.status === "running" ? "running" : rung.status} />
            </span>
          </li>
        ))}
        {last && last.to === null ? <li className="text-[12.5px] text-text-muted">→ ladder exhausted</li> : null}
      </ol>
      {last ? (
        <p className="mt-3 text-[12px] text-text-muted">
          {last.from} failed {last.failedChecks.join(", ")}; policy reasons: <span className="font-mono text-[11px]">{last.reasonCodes.join(", ")}</span>
        </p>
      ) : null}
    </PanelFrame>
  );
}

export function ResultPanel({
  state,
  snapshot,
  onOpenReport,
}: {
  state: TheaterState;
  snapshot: Snapshot;
  onOpenReport: () => void;
}) {
  const outcome = snapshot.job.result ? readOutcome(snapshot.job.result) : null;
  const promoted = outcome?.attempts.find((a) => a.version === outcome.promotedVersion && a.passed) ?? null;
  const referenceCost = outcome?.referenceCost ?? (state.reference.ready ? { ...state.reference.ready.cost } : null);
  const auditTargets = [snapshot.job.id, ...(snapshot.workflow ? [snapshot.workflow.request_id] : []), ...snapshot.versions.map((v) => v.id)];
  const auditHref = `/app/audit?${auditTargets.map((id) => `target=${encodeURIComponent(id)}`).join("&")}`;
  const erasure = snapshot.job.result?.delta_erasure as Record<string, unknown> | undefined;
  return (
    <PanelFrame
      eyebrow="Result"
      title={state.finished?.status === "failed" ? "The job failed" : outcome?.promotedVersion !== null && outcome?.promotedVersion !== undefined ? `v${outcome.promotedVersion} promoted` : "Nothing promoted"}
      at={state.finished?.ts}
    >
      {state.finished?.error ? <p className="mb-3 text-[13px] text-danger">{state.finished.error}</p> : null}
      {outcome ? (
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-[12.5px]" aria-label="Original, unlearned and retrained models">
            <thead className="text-text-dim">
              <tr>
                <th className="px-1 font-normal">Model</th>
                <th className="px-1 font-normal">Test acc.</th>
                <th className="px-1 font-normal">Hospital&rsquo;s data (forgetting)</th>
                <th className="px-1 font-normal">Distance ratio</th>
                <th className="px-1 font-normal">Cost</th>
              </tr>
            </thead>
            <tbody className="text-text-muted [&_td]:px-1 [&_td]:py-1.5">
              <tr>
                <td className="text-text">Original v0</td>
                <td>{percent(outcome.original?.testAccuracy)}</td>
                <td>
                  {percent(outcome.original?.targetAccuracy)}{" "}
                  <span className="text-text-dim">
                    {outcome.original?.targetAccuracy !== null && outcome.original?.targetAccuracy !== undefined && outcome.reference?.targetAccuracy !== null && outcome.reference?.targetAccuracy !== undefined
                      ? `(${points(outcome.original.targetAccuracy - outcome.reference.targetAccuracy)} vs ref)`
                      : ""}
                  </span>
                </td>
                <td>1.000 (by definition)</td>
                <td className="text-text-dim">trained before the request</td>
              </tr>
              <tr>
                <td className="text-text">{promoted ? `Unlearned v${promoted.version} (${promoted.strategy})` : "Unlearned"}</td>
                <td>{promoted ? percent(promoted.testAccuracy) : "—"}</td>
                <td>
                  {promoted ? percent(promoted.targetAccuracy) : "—"} <span className="text-text-dim">{promoted ? `(${points(promoted.forgettingGap)} vs ref)` : ""}</span>
                </td>
                <td>{promoted ? fixed(promoted.distanceRatio) : "—"}</td>
                <td>
                  {describeCost(outcome.totalCost)}
                  {outcome.totalCost?.storageBytes !== null && outcome.totalCost?.storageBytes !== undefined ? ` · stored artefacts ${formatBytes(outcome.totalCost.storageBytes)}` : ""}
                  <span className="block text-[11px] text-text-dim">all attempts</span>
                </td>
              </tr>
              <tr>
                <td className="text-text">Retrained reference</td>
                <td>{percent(outcome.reference?.testAccuracy)}</td>
                <td>{percent(outcome.reference?.targetAccuracy)}</td>
                <td>0 (it is the reference)</td>
                <td>
                  {describeCost(referenceCost)}
                  {referenceCost?.storageBytes !== null && referenceCost?.storageBytes !== undefined ? ` · stored artefacts ${formatBytes(referenceCost.storageBytes)}` : ""}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-[12.5px] text-text-muted">The outcome summary appears when the job has finished.</p>
      )}
      {erasure && typeof erasure.method === "string" ? (
        <p className="mt-3 text-[11.5px] text-text-dim">
          Stored deltas of the hospital: {String(erasure.records ?? "?")} records, {String(erasure.files_erased ?? "?")} files {erasure.method}.
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-3 text-[13px]">
        {snapshot.report_available ? (
          <button type="button" onClick={onOpenReport} className="rounded-full border border-line-strong px-3 py-1.5 hover:border-glow-300/70">
            Open the run report
          </button>
        ) : null}
        <Link href={auditHref} className="rounded-full border border-line-strong px-3 py-1.5 hover:border-glow-300/70">
          Audit entries ({snapshot.audit.length})
        </Link>
      </div>
      {snapshot.audit.length ? (
        <details className="mt-3 text-[12px]">
          <summary className="cursor-pointer text-text-muted hover:text-text">Audit trail of this job</summary>
          <ul className="mt-2 space-y-1">
            {snapshot.audit.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center gap-x-3 font-mono text-[11px] text-text-muted">
                <span className="text-text-dim">#{entry.id}</span>
                <span>{entry.action}</span>
                <span className="text-text-dim">{dateTime(entry.ts)}</span>
                {entry.event_payload_matches === true ? (
                  <span className="inline-flex items-center gap-1 text-success">
                    <Check size={11} /> event payload matches its audited hash
                  </span>
                ) : entry.event_payload_matches === false ? (
                  <span className="text-danger">event payload does not match its audited hash</span>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </PanelFrame>
  );
}

export function FederationPanel({ snapshot, layout, colors }: { snapshot: Snapshot; layout: Layout; colors: string[] }) {
  const training = snapshot.training;
  return (
    <PanelFrame eyebrow="Before the request" title="The federation and its global model" at={training?.finished_at}>
      <div className="grid gap-5 md:grid-cols-2">
        <InfluenceLegend layout={layout} colors={colors} measure={snapshot.influence_measure} />
        <Facts
          rows={[
            ["Training job", training ? <Link className="text-glow-300 hover:text-glow-100" href="/app/jobs">{training.job_id.slice(0, 8)}</Link> : "not linked"],
            ["Rounds", training?.rounds ?? "—"],
            ["Test accuracy (v0)", percent(training?.test_accuracy)],
            ["Finished", dateTime(training?.finished_at)],
          ]}
        />
      </div>
    </PanelFrame>
  );
}
