"use client";

import { motion } from "framer-motion";
import type { ReactNode } from "react";

/** One labelled bar. `value` null = not measured: no bar, "—" as the value. */
export interface Bar {
  key: string;
  label: string;
  value: number | null;
  /** The value as text (units included). */
  display: string;
  /** A `--color-series-*` (identity) or token colour. */
  color: string;
}

/**
 * Small horizontal bar chart: one row per entity, label left, value right, thin
 * 10px bars with rounded data ends growing from a shared zero. Identity is carried
 * by the row label (direct labelling), never by colour alone. An optional marker is
 * a dashed, labelled reference line (for example "goal").
 */
export function BarChart({
  title,
  hint,
  icon,
  bars,
  max,
  marker,
  delay = 0,
}: {
  title: string;
  hint?: string;
  icon?: ReactNode;
  bars: Bar[];
  /** Domain end; default: the largest value (or marker). */
  max?: number;
  marker?: { value: number; label: string } | null;
  delay?: number;
}) {
  const values = bars.map((b) => b.value).filter((v): v is number => v !== null);
  const top = max ?? Math.max(...values, marker?.value ?? 0, 1e-9);
  const at = (v: number) => `${Math.max(0, Math.min(1, v / top)) * 100}%`;
  return (
    <figure className="rounded-2xl border border-line bg-ink-900/40 p-4">
      <figcaption className="mb-3 flex items-start gap-2.5">
        {icon ? (
          <span aria-hidden className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line-strong bg-ink-850/70 text-glow-300">
            {icon}
          </span>
        ) : null}
        <span>
          <span className="block text-[13.5px] text-text">{title}</span>
          {hint ? <span className="block text-[11.5px] text-text-dim">{hint}</span> : null}
        </span>
      </figcaption>
      <div className="relative space-y-2.5">
        {bars.map((bar, i) => (
          <div key={bar.key} className="grid grid-cols-[minmax(0,7.5rem)_1fr_auto] items-center gap-2.5" title={`${bar.label}: ${bar.display}`}>
            <span className="truncate text-[12px] text-text-muted">{bar.label}</span>
            <span className="relative h-2.5 rounded-full bg-text/[0.06]">
              {bar.value !== null ? (
                <motion.span
                  className="absolute inset-y-0 left-0 rounded-full"
                  style={{ background: bar.color }}
                  initial={{ width: 0 }}
                  animate={{ width: at(bar.value) }}
                  transition={{ duration: 0.8, delay: delay + i * 0.08, ease: [0.16, 1, 0.3, 1] }}
                />
              ) : null}
              {marker ? (
                <span aria-hidden className="absolute -top-1 -bottom-1 border-l border-dashed border-text/70" style={{ left: at(marker.value) }} />
              ) : null}
            </span>
            <span className="min-w-[4.5rem] text-right text-[12.5px] text-text tabular-nums">{bar.display}</span>
          </div>
        ))}
      </div>
      {marker ? (
        <p className="mt-2.5 flex items-center gap-1.5 text-[11px] text-text-dim">
          <span aria-hidden className="inline-block h-3 border-l border-dashed border-text/70" /> {marker.label}
        </p>
      ) : null}
    </figure>
  );
}

/** Colour swatch + label: the legend entry for an identity colour. */
export function LegendItem({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-text-muted">
      <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
      {children}
    </span>
  );
}

/**
 * Small vertical column chart: one 4px-rounded column per entity growing from a
 * shared baseline, its value on top and its name underneath (identity never by
 * colour alone). An optional dashed, labelled goal line.
 */
export function ColumnChart({
  title,
  hint,
  icon,
  bars,
  max,
  marker,
  delay = 0,
}: {
  title: string;
  hint?: string;
  icon?: ReactNode;
  bars: Bar[];
  max?: number;
  marker?: { value: number; label: string } | null;
  delay?: number;
}) {
  const values = bars.map((b) => b.value).filter((v): v is number => v !== null);
  const top = max ?? Math.max(...values, marker?.value ?? 0, 1e-9);
  const at = (v: number) => `${Math.max(0, Math.min(1, v / top)) * 100}%`;
  return (
    <figure className="rounded-2xl border border-line bg-ink-900/40 p-4" data-chart={title}>
      <figcaption className="flex items-start gap-2.5">
        {icon ? (
          <span aria-hidden className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line-strong bg-ink-850/70 text-glow-300">
            {icon}
          </span>
        ) : null}
        <span>
          <span className="block text-[14px] text-text">{title}</span>
          {hint ? <span className="block text-[11.5px] text-text-dim">{hint}</span> : null}
        </span>
      </figcaption>
      <div className="relative mt-8 h-36 border-b border-line-strong">
        {marker ? (
          <span aria-hidden data-marker className="absolute inset-x-0 z-10 border-t border-dashed border-text/70" style={{ bottom: at(marker.value) }} />
        ) : null}
        <div className="absolute inset-0 flex justify-around gap-3 px-1">
          {bars.map((bar, i) => (
            <div key={bar.key} className="relative h-full w-full max-w-14" title={`${bar.label}: ${bar.display}`}>
              {bar.value !== null ? (
                <motion.span
                  className="absolute inset-x-0 bottom-0 rounded-t-[4px]"
                  style={{ background: bar.color }}
                  initial={{ height: 0 }}
                  animate={{ height: at(bar.value) }}
                  transition={{ duration: 0.9, delay: delay + i * 0.1, ease: [0.16, 1, 0.3, 1] }}
                >
                  <span className="absolute -top-5 left-1/2 -translate-x-1/2 text-[12px] whitespace-nowrap text-text tabular-nums">{bar.display}</span>
                </motion.span>
              ) : (
                <span className="absolute inset-x-0 bottom-1 text-center text-[12px] text-text-dim">{bar.display}</span>
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-1.5 flex justify-around gap-3 px-1">
        {bars.map((bar) => (
          <span key={bar.key} className="w-full max-w-14 text-center text-[11px] leading-tight text-text-muted">
            {bar.label}
          </span>
        ))}
      </div>
      {marker ? (
        <p className="mt-2 flex items-center gap-1.5 text-[11px] text-text-dim">
          <span aria-hidden className="inline-block w-4 border-t border-dashed border-text/70" /> {marker.label}
        </p>
      ) : null}
    </figure>
  );
}
