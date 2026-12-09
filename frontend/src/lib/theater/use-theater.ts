"use client";

/**
 * Loads a job's Theater snapshot and events, follows the live stream while the
 * job runs, and drives playback. Live and replay feed the SAME timeline to the
 * SAME reducer; only the playhead differs.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";

import { api, call } from "@/lib/api/client";
import { FINAL_EVENTS, followJobEvents, type StreamState } from "@/lib/api/sse";
import { fingerprint } from "@/lib/theater/fingerprint";
import { stateAt } from "@/lib/theater/reducer";
import { buildTimeline, type JobEvent, type TimelineEntry } from "@/lib/theater/timeline";

const HISTORY_PAGE = 500;
export const SPEEDS = [1, 2, 4, 8, 16] as const;
export type Speed = (typeof SPEEDS)[number];
/** Replay waits the real gap between two entries, clamped to this range, divided by the speed. */
export const REPLAY_GAP_MS = { min: 350, max: 6_000 } as const;

export type Mode = "live" | "replay";

async function loadHistory(jobId: string): Promise<JobEvent[]> {
  const all: JobEvent[] = [];
  let after = 0;
  for (;;) {
    const page = await call((headers) =>
      api.GET("/jobs/{job_id}/events/history", { params: { path: { job_id: jobId }, query: { after } }, headers }),
    );
    all.push(...page);
    const last = page.at(-1);
    if (page.length < HISTORY_PAGE || !last) return all;
    after = last.id;
  }
}

/**
 * The job's status now: the status recorded when the snapshot loaded, moved forward
 * by the job.* events loaded since. It follows the stream, not the replay playhead.
 */
export function currentJobStatus(recorded: string, events: readonly JobEvent[]): string {
  let status = recorded;
  for (const event of events) {
    if (event.type === "job.started" && status === "queued") status = "running";
    else if (event.type === "job.succeeded") status = "succeeded";
    else if (event.type === "job.failed") status = "failed";
  }
  return status;
}

/** Replay delay before entry `index` (real gap to the previous entry, clamped, at `speed`). */
export function replayDelay(timeline: readonly TimelineEntry[], index: number, speed: number): number {
  const previous = timeline[index - 1];
  const next = timeline[index];
  if (!previous || !next) return REPLAY_GAP_MS.min / speed;
  const gap = Date.parse(next.ts) - Date.parse(previous.ts);
  return Math.min(REPLAY_GAP_MS.max, Math.max(REPLAY_GAP_MS.min, Number.isFinite(gap) ? gap : 0)) / speed;
}

export function useTheater(jobId: string) {
  const client = useQueryClient();
  const snapshot = useQuery({
    queryKey: ["theater", jobId],
    queryFn: () => call((headers) => api.GET("/jobs/{job_id}/theater", { params: { path: { job_id: jobId } }, headers })),
  });
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [eventsError, setEventsError] = useState<unknown>(null);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [stream, setStream] = useState<StreamState | "idle">("idle");

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const history = await loadHistory(jobId);
        if (controller.signal.aborted) return;
        setEvents(history);
        setHistoryLoaded(true);
        if (history.some((event) => FINAL_EVENTS.has(event.type))) {
          setStream("ended");
          return;
        }
        await followJobEvents(jobId, {
          after: history.at(-1)?.id ?? 0,
          signal: controller.signal,
          onEvent: (event) => {
            setEvents((previous) => [...previous, event]);
            // The workflow, versions and audit entries change when the job ends.
            if (FINAL_EVENTS.has(event.type)) void client.invalidateQueries({ queryKey: ["theater", jobId] });
          },
          onState: setStream,
        });
      } catch (error) {
        if (!controller.signal.aborted) setEventsError(error);
      }
    })();
    return () => controller.abort();
  }, [jobId, client]);

  const timeline = useMemo(() => (snapshot.data ? buildTimeline(snapshot.data, events) : []), [snapshot.data, events]);
  const finished = events.some((event) => FINAL_EVENTS.has(event.type));

  // Playback. Live follows the newest entry; replay owns the playhead.
  const [mode, setModeState] = useState<Mode | null>(null);
  // Infinity = "at the end": a finished job opens on its final state.
  const [replayPosition, setReplayPosition] = useState(Number.POSITIVE_INFINITY);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>(2);
  const effectiveMode: Mode = mode ?? (historyLoaded && !finished ? "live" : "replay");
  const position = effectiveMode === "live" ? timeline.length : Math.min(replayPosition, timeline.length);

  useEffect(() => {
    if (effectiveMode !== "replay" || !playing || position >= timeline.length) return;
    const timer = setTimeout(() => {
      setReplayPosition(position + 1);
      if (position + 1 >= timeline.length) setPlaying(false);
    }, replayDelay(timeline, position, speed));
    return () => clearTimeout(timer);
  }, [effectiveMode, playing, position, timeline, speed]);

  const setMode = useCallback(
    (next: Mode) => {
      if (next === "replay") setReplayPosition(Number.POSITIVE_INFINITY);
      setPlaying(false);
      setModeState(next);
    },
    [],
  );
  const seek = useCallback(
    (next: number) => {
      setModeState("replay");
      setReplayPosition(Math.max(0, Math.min(next, timeline.length)));
    },
    [timeline.length],
  );
  const play = useCallback(() => {
    setModeState("replay");
    setReplayPosition((current) => (current >= timeline.length ? 0 : current));
    setPlaying(true);
  }, [timeline.length]);

  const state = useMemo(() => stateAt(timeline, position), [timeline, position]);
  const print = useMemo(() => fingerprint(state), [state]);

  return {
    snapshot,
    events,
    eventsError,
    historyLoaded,
    stream,
    timeline,
    finished,
    mode: effectiveMode,
    setMode,
    position,
    seek,
    playing,
    play,
    pause: () => setPlaying(false),
    speed,
    setSpeed,
    state,
    fingerprint: print,
    canGoLive: !finished,
  };
}

export type TheaterModel = ReturnType<typeof useTheater>;
