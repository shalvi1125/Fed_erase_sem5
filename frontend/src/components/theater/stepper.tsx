"use client";

import { Alert, Check } from "@/components/ui/icons";
import type { PhaseItem } from "@/lib/theater/derive";

const formatTime = (ts: string | null) =>
  ts ? new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";

const DOT: Record<PhaseItem["tone"], string> = {
  done: "bg-glow-300 shadow-[0_0_10px_#6fb7ff]",
  passed: "bg-success",
  failed: "bg-danger",
  info: "bg-text-muted",
};

/**
 * The accessible 2D view: every phase that has a record or event, with its real
 * timestamp. Nothing is listed before it happens; while the job runs, the last
 * line says what the page is waiting for.
 */
export function Stepper({
  items,
  running,
  waitingFor,
  onSelect,
}: {
  items: PhaseItem[];
  running: boolean;
  waitingFor: string | null;
  onSelect?: (item: PhaseItem) => void;
}) {
  return (
    <ol className="relative space-y-0.5" aria-label="Unlearning steps, in order">
      {items.map((item, index) => {
        const latest = index === items.length - 1;
        return (
          <li
            key={item.id}
            data-phase={item.key}
            data-step={item.id}
            data-attempt={item.attempt ?? undefined}
            data-seq={item.seq ?? undefined}
            aria-current={latest ? "step" : undefined}
            className={`group relative rounded-xl px-3 py-2 ${latest ? "bg-blue-700/12 ring-1 ring-glow-300/30" : ""}`}
          >
            <button
              type="button"
              className="flex w-full items-start gap-3 text-left disabled:cursor-default"
              onClick={() => onSelect?.(item)}
              disabled={!onSelect}
            >
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[item.tone]}`} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="text-[13px] text-text">
                    {item.attempt !== null ? <span className="text-text-dim">Attempt {item.attempt} · </span> : null}
                    {item.title}
                    {item.tone === "failed" ? <Alert size={12} className="ml-1 inline text-danger" aria-label="failed" /> : null}
                    {item.tone === "passed" ? <Check size={12} className="ml-1 inline text-success" aria-label="passed" /> : null}
                  </span>
                  <time dateTime={item.at ?? undefined} className="font-mono text-[11px] text-text-dim">
                    {formatTime(item.at)}
                  </time>
                </span>
                {item.detail ? <span className="mt-0.5 block text-[11.5px] break-words text-text-muted">{item.detail}</span> : null}
              </span>
            </button>
          </li>
        );
      })}
      {running ? (
        <li className="flex items-center gap-3 px-3 py-2 text-[12px] text-text-dim" data-step="waiting">
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full border border-glow-300/60" aria-hidden />
          {waitingFor ?? "Waiting for the next event from the job…"}
        </li>
      ) : null}
    </ol>
  );
}
