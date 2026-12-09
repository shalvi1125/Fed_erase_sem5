/**
 * Server-Sent Events over fetch (EventSource cannot send a bearer token). Each
 * event's id is the job's gap-free sequence number, so a reconnect with
 * Last-Event-ID resumes exactly where the stream stopped; nothing is lost or
 * replayed twice. The server ends the stream after the job's final event.
 */
import type { JobEvent } from "@/lib/theater/timeline";
import { getAccessToken, mightHaveSession, refreshSession } from "@/lib/auth/session";
import { API_BASE_URL } from "@/lib/env";

export interface SseMessage {
  id: string | null;
  event: string;
  data: string;
}

/** Parse an SSE byte stream into messages (comments and retry fields are skipped). */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let message: SseMessage = { id: null, event: "message", data: "" };
  let hasData = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.search(/\r\n|\r|\n/);
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + (buffer.startsWith("\r\n", newline) ? 2 : 1));
        if (line === "") {
          if (hasData) yield message;
          message = { id: null, event: "message", data: "" };
          hasData = false;
        } else if (!line.startsWith(":")) {
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          const raw = colon < 0 ? "" : line.slice(colon + 1);
          const text = raw.startsWith(" ") ? raw.slice(1) : raw;
          if (field === "data") {
            message.data = hasData ? `${message.data}\n${text}` : text;
            hasData = true;
          } else if (field === "event") message.event = text;
          else if (field === "id") message.id = text;
        }
        newline = buffer.search(/\r\n|\r|\n/);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export type StreamState = "connecting" | "open" | "reconnecting" | "ended" | "unauthorized";

/** Event types after which a job emits nothing more. */
export const FINAL_EVENTS: ReadonlySet<string> = new Set(["job.succeeded", "job.failed"]);
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Follow a job's events after `after` until its final event (or `signal` aborts).
 * Reconnects with backoff and Last-Event-ID; refreshes the access token on 401.
 */
export async function followJobEvents(
  jobId: string,
  options: { after: number; signal: AbortSignal; onEvent: (event: JobEvent) => void; onState: (state: StreamState) => void },
): Promise<void> {
  const { signal, onEvent, onState } = options;
  let last = options.after;
  let failures = 0;
  onState("connecting");
  while (!signal.aborted) {
    try {
      if (!getAccessToken() && mightHaveSession()) await refreshSession();
      const token = getAccessToken();
      const headers: Record<string, string> = { Accept: "text/event-stream" };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (last > 0) headers["Last-Event-ID"] = String(last);
      const response = await fetch(`${API_BASE_URL}/jobs/${encodeURIComponent(jobId)}/events`, {
        headers,
        signal,
        cache: "no-store",
        credentials: "include",
      });
      if (response.status === 401) {
        if ((await refreshSession()) === "ok") continue;
        onState("unauthorized");
        return;
      }
      if (!response.ok || !response.body) throw new Error(`stream answered ${response.status}`);
      onState("open");
      failures = 0;
      for await (const message of readSse(response.body)) {
        const event = JSON.parse(message.data) as JobEvent;
        if (event.id <= last) continue; // never apply an event twice
        last = event.id;
        onEvent(event);
      }
      // The server closes the stream only once the job is over and every event was sent.
      onState("ended");
      return;
    } catch {
      if (signal.aborted) return;
      onState("reconnecting");
      failures += 1;
      await sleep(Math.min(15_000, 1_000 * 2 ** Math.min(failures, 4)), signal);
    }
  }
}
