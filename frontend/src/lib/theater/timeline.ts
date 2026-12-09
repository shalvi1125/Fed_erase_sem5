/**
 * The Theater's input: one ordered timeline of REAL records. Workflow steps come
 * from the deletion request row and the audit log (snapshot); everything after
 * that is the job's event stream, exactly as stored (same ids, types, payloads).
 */
import type { Schemas } from "@/lib/api/client";

export type Snapshot = Schemas["TheaterOut"];
export type JobEvent = Schemas["JobEventOut"];

export interface TimelineEntry {
  /** Stable key: `record:<type>` for DB records, `event:<seq>` for job events. */
  key: string;
  source: "record" | "event";
  /** Job event sequence number (events only). */
  seq: number | null;
  type: string;
  ts: string;
  payload: Record<string, unknown>;
}

/** Workflow records of the deletion request, in time order (only those that happened). */
export function workflowEntries(snapshot: Snapshot): TimelineEntry[] {
  const wf = snapshot.workflow;
  if (!wf) return [];
  const records: [string, string | null | undefined, Record<string, unknown>][] = [
    ["workflow.created", wf.created_at, { reason: wf.reason, by: wf.requested_by }],
    ["workflow.submit_step_up", wf.submit_step_up_at, { by: wf.requested_by }],
    ["workflow.submitted", wf.submitted_at, { by: wf.requested_by }],
    ["workflow.decide_step_up", wf.decide_step_up_at, { by: wf.decided_by }],
    ["workflow.approved", wf.decided_at, { by: wf.decided_by, note: wf.decision_note, status: wf.status }],
  ];
  return records
    .filter((record): record is [string, string, Record<string, unknown>] => typeof record[1] === "string")
    .map(([type, ts, payload]) => ({ key: `record:${type}`, source: "record" as const, seq: null, type, ts, payload }))
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
}

export function eventEntry(event: JobEvent): TimelineEntry {
  return { key: `event:${event.id}`, source: "event", seq: event.id, type: event.type, ts: event.ts, payload: event.payload };
}

/** Workflow records first (they precede the job), then events in sequence order, deduplicated. */
export function buildTimeline(snapshot: Snapshot, events: readonly JobEvent[]): TimelineEntry[] {
  const seen = new Set<number>();
  const ordered = [...events].sort((a, b) => a.id - b.id).filter((event) => (seen.has(event.id) ? false : (seen.add(event.id), true)));
  return [...workflowEntries(snapshot), ...ordered.map(eventEntry)];
}
