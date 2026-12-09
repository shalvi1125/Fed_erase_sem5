"use client";

import { useId, useState } from "react";

import { Alert, Check } from "@/components/ui/icons";

export interface ChartPoint {
  /** Category label on the x axis (layer group, round...). */
  label: string;
  y: number;
  /** Real timestamp of the event that produced this value. */
  ts: string;
  /** Attempt the point belongs to (points of a new attempt start a new segment). */
  segment: number;
}

export interface ReferenceLine {
  y: number;
  label: string;
}

const W = 340;
const H = 150;
const PAD = { left: 40, right: 74, top: 12, bottom: 22 };

/**
 * One measured series as a line (2px) with markers, dashed labelled reference
 * lines, a hover crosshair + tooltip and a values table. Single series: the
 * title names it, so there is no legend box. One y axis only.
 */
export function LineChart({
  title,
  description,
  points,
  references = [],
  format,
  domain,
}: {
  title: string;
  description: string;
  points: ChartPoint[];
  references?: ReferenceLine[];
  format: (y: number) => string;
  domain?: [number, number];
}) {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const values = [...points.map((p) => p.y), ...references.map((r) => r.y)];
  const lo = domain?.[0] ?? Math.min(...values, 0);
  const hi = domain?.[1] ?? Math.max(...values, lo + 1e-6);
  const span = hi - lo || 1;
  const x = (i: number) => PAD.left + (points.length <= 1 ? (W - PAD.left - PAD.right) / 2 : (i / (points.length - 1)) * (W - PAD.left - PAD.right));
  const y = (v: number) => PAD.top + (1 - (v - lo) / span) * (H - PAD.top - PAD.bottom);
  const segments = [...new Set(points.map((p) => p.segment))].map((segment) =>
    points.map((p, i) => ({ p, i })).filter(({ p }) => p.segment === segment),
  );
  const ticks = [lo, lo + span / 2, hi];
  const active = hover === null ? null : points[hover];

  return (
    <figure className="min-w-0" aria-labelledby={`${id}-t`} aria-describedby={`${id}-d`}>
      <figcaption>
        <p id={`${id}-t`} className="text-[13px] text-text">
          {title}
        </p>
        <p id={`${id}-d`} className="text-[11.5px] text-text-dim">
          {description}
        </p>
      </figcaption>
      <div className="relative mt-2">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full overflow-visible"
          role="img"
          aria-label={`${title}: ${points.length} measured value${points.length === 1 ? "" : "s"}`}
          onPointerLeave={() => setHover(null)}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const px = ((event.clientX - box.left) / box.width) * W;
            let best = 0;
            points.forEach((_, i) => {
              if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
            });
            setHover(points.length ? best : null);
          }}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} stroke="rgb(168 196 255 / 0.1)" />
              <text x={PAD.left - 6} y={y(tick) + 3.5} textAnchor="end" className="fill-text-dim text-[9.5px]">
                {format(tick)}
              </text>
            </g>
          ))}
          {references.map((ref) => (
            <g key={ref.label}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(ref.y)} y2={y(ref.y)} stroke="rgb(244 247 255 / 0.45)" strokeDasharray="4 4" />
              <text x={W - PAD.right + 6} y={y(ref.y) + 3.5} className="fill-text-muted text-[9.5px]">
                {ref.label}
              </text>
            </g>
          ))}
          {segments.map((segment, s) => (
            <polyline
              key={s}
              fill="none"
              stroke="var(--color-glow-300)"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              points={segment.map(({ p, i }) => `${x(i)},${y(p.y)}`).join(" ")}
            />
          ))}
          {active && hover !== null ? (
            <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} stroke="rgb(244 247 255 / 0.35)" />
          ) : null}
          {points.map((p, i) => (
            <circle key={`${p.ts}-${i}`} cx={x(i)} cy={y(p.y)} r={hover === i ? 5 : 4} fill="var(--color-glow-300)" stroke="var(--color-ink-900)" strokeWidth={2} />
          ))}
          {points.length ? (
            <text x={x(points.length - 1)} y={H - 6} textAnchor="end" className="fill-text-dim text-[9.5px]">
              {points.at(-1)?.label}
            </text>
          ) : null}
        </svg>
        {active && hover !== null ? (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-lg border border-line-strong bg-ink-900/95 px-2.5 py-1.5 text-[11.5px] whitespace-nowrap shadow-glass"
            style={{ left: `${(x(hover) / W) * 100}%` }}
          >
            <span className="text-text">{format(active.y)}</span>
            <span className="text-text-dim"> · {active.label} · {new Date(active.ts).toLocaleTimeString()}</span>
          </div>
        ) : null}
      </div>
      <details className="mt-1 text-[11.5px] text-text-dim">
        <summary className="cursor-pointer hover:text-text-muted">Show values</summary>
        <table className="mt-1 w-full text-left">
          <thead>
            <tr>
              <th className="font-normal">Step</th>
              <th className="font-normal">Value</th>
              <th className="font-normal">Time</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p, i) => (
              <tr key={`${p.ts}-${i}`}>
                <td>{p.label}</td>
                <td className="text-text-muted">{format(p.y)}</td>
                <td>{new Date(p.ts).toLocaleTimeString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/** A verification check: measured value against its threshold, verdict with icon + label. */
export function Gauge({
  name,
  value,
  threshold,
  passed,
  rule,
  absolute = false,
  format,
}: {
  name: string;
  value: number | null;
  threshold: number | null;
  passed: boolean;
  rule: string;
  absolute?: boolean;
  format: (v: number) => string;
}) {
  const shown = value === null ? null : absolute ? Math.abs(value) : value;
  const max = Math.max((threshold ?? 0) * 2, (shown ?? 0) * 1.15, 1e-6);
  const fill = shown === null ? 0 : Math.max(0, Math.min(1, shown / max));
  const mark = threshold === null ? null : Math.max(0, Math.min(1, threshold / max));
  return (
    <div className="rounded-xl border border-line bg-ink-900/50 p-3" data-check={name} data-passed={passed}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] capitalize">{name}</span>
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${
            passed ? "border-success/40 bg-success/10 text-success" : "border-danger/40 bg-danger/10 text-danger"
          }`}
        >
          {passed ? <Check size={12} /> : <Alert size={12} />} {passed ? "Pass" : "Fail"}
        </span>
      </div>
      <div className="relative mt-3 h-2 rounded-full bg-text/8" aria-hidden>
        <div className="absolute inset-y-0 left-0 rounded-full bg-glow-300/70" style={{ width: `${fill * 100}%` }} />
        {mark !== null ? <div className="absolute -top-1 -bottom-1 w-0.5 rounded bg-text" style={{ left: `${mark * 100}%` }} /> : null}
      </div>
      <p className="mt-2 text-[11.5px] text-text-muted">
        {shown === null ? "not measured" : format(absolute && value !== null ? Math.abs(value) : (shown ?? 0))}
        {threshold !== null ? <span className="text-text-dim"> · threshold {format(threshold)}</span> : null}
      </p>
      <p className="mt-0.5 font-mono text-[10.5px] text-text-dim">{rule}</p>
    </div>
  );
}
