"use client";

import type { TheaterModel } from "@/lib/theater/use-theater";
import { REPLAY_GAP_MS, SPEEDS, type Speed } from "@/lib/theater/use-theater";

const STREAM_LABEL: Record<string, string> = {
  idle: "loading history",
  connecting: "connecting",
  open: "connected",
  reconnecting: "reconnecting…",
  ended: "stream ended",
  unauthorized: "signed out",
};

/** Live / replay switch, play, pause, step, scrub and speed. The playhead is an entry index. */
export function Controls({ model }: { model: TheaterModel }) {
  const { timeline, position, mode, playing, speed, finished } = model;
  const current = timeline[position - 1];
  const button =
    "inline-flex h-8 items-center justify-center rounded-full border border-line-strong px-3 text-[12.5px] hover:border-glow-300/70 disabled:opacity-40 disabled:hover:border-line-strong";
  return (
    <div className="glass rounded-[var(--radius-glass)] px-4 py-3" role="group" aria-label="Playback">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-full border border-line-strong p-0.5" role="radiogroup" aria-label="Mode">
          {(["live", "replay"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              disabled={m === "live" && finished}
              title={m === "live" && finished ? "The job has finished; replay it instead" : undefined}
              onClick={() => model.setMode(m)}
              className={`h-7 rounded-full px-3 text-[12.5px] capitalize disabled:opacity-40 ${mode === m ? "bg-blue-700/40 text-text" : "text-text-muted hover:text-text"}`}
            >
              {m}
            </button>
          ))}
        </div>
        <button type="button" className={button} onClick={() => model.seek(position - 1)} disabled={position <= 0} aria-label="Previous event">
          ‹
        </button>
        {playing ? (
          <button type="button" className={`${button} min-w-16`} onClick={model.pause}>
            Pause
          </button>
        ) : (
          <button type="button" className={`${button} min-w-16`} onClick={model.play} disabled={timeline.length === 0}>
            {position >= timeline.length ? "Replay" : "Play"}
          </button>
        )}
        <button
          type="button"
          className={button}
          onClick={() => model.seek(position + 1)}
          disabled={position >= timeline.length}
          aria-label="Next event"
        >
          ›
        </button>
        <label className="ml-1 flex items-center gap-1.5 text-[12px] text-text-muted">
          Speed
          <select
            value={speed}
            onChange={(event) => model.setSpeed(Number(event.target.value) as Speed)}
            className="h-8 rounded-full border border-line-strong bg-ink-900 px-2 text-[12.5px] text-text"
          >
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s}×
              </option>
            ))}
          </select>
        </label>
        <span className="ml-auto inline-flex items-center gap-2 text-[12px] text-text-muted" aria-live="polite">
          {mode === "live" ? (
            <>
              <span className={`h-2 w-2 rounded-full ${model.stream === "open" ? "animate-pulse bg-success" : "bg-warning"}`} aria-hidden />
              Live · {STREAM_LABEL[model.stream] ?? model.stream}
            </>
          ) : (
            <>Replay of recorded events</>
          )}
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={timeline.length}
        step={1}
        value={position}
        onChange={(event) => model.seek(Number(event.target.value))}
        className="mt-3 w-full accent-[var(--color-glow-300)]"
        aria-label="Playhead (event index)"
        aria-valuetext={current ? `event ${position} of ${timeline.length}: ${current.type}` : `before the first event, ${timeline.length} in total`}
      />
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11.5px] text-text-dim">
        <span>
          {position} / {timeline.length}
          {current ? (
            <>
              {" · "}
              <span className="font-mono text-text-muted">{current.type}</span> · {new Date(current.ts).toLocaleString()}
            </>
          ) : null}
        </span>
        <span title="Same events in, same state out: a live run and its replay end on the same fingerprint.">
          State fingerprint <code className="text-text-muted" data-fingerprint={model.fingerprint}>{model.fingerprint}</code>
        </span>
      </div>
      <p className="mt-1 text-[11px] text-text-dim">
        Replay waits the real gap between two events, clamped to {REPLAY_GAP_MS.min / 1000}–{REPLAY_GAP_MS.max / 1000} s, divided by the speed.
        Every time shown is the recorded one.
      </p>
    </div>
  );
}
