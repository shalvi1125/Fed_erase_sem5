/**
 * Client session. The access token lives ONLY in this module's memory (never in
 * storage); the refresh token is an httpOnly cookie the browser sends to /auth/*.
 * A reload therefore starts "unknown" and recovers through a silent refresh.
 */
import type { components } from "@/lib/api/schema";
import { API_BASE_URL } from "@/lib/env";

export type User = components["schemas"]["UserOut"];
export type SessionResponse = components["schemas"]["SessionResponse"];
export type Role = "platform_admin" | "hospital_admin" | "auditor";

export type SessionState =
  | { status: "unknown"; user: null }
  | { status: "anonymous"; user: null; reason?: "expired" | "signed-out" }
  | { status: "authenticated"; user: User };

/** "rate-limited": the API asked us to slow down (429); the session is probably fine. */
export type RefreshOutcome = "ok" | "unauthenticated" | "unavailable" | "rate-limited";

export const CSRF_COOKIE = "federase_csrf";
/** Refresh this long before the access token expires. */
const REFRESH_LEAD_MS = 60_000;

const SERVER_STATE: SessionState = { status: "unknown", user: null };
let state: SessionState = SERVER_STATE;
let access: { value: string; expiresAt: number } | null = null;
let csrfMemory: string | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let inflight: Promise<RefreshOutcome> | null = null;
const listeners = new Set<() => void>();

function emit(next: SessionState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getSnapshot = (): SessionState => state;
export const getServerSnapshot = (): SessionState => SERVER_STATE;

/** The current access token, or null when absent or about to expire. */
export function getAccessToken(now = Date.now()): string | null {
  return access && access.expiresAt - 5_000 > now ? access.value : null;
}

export function readCookie(name: string, cookie = typeof document === "undefined" ? "" : document.cookie): string | null {
  for (const part of cookie.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

/** The CSRF token for cookie-authenticated calls (cookie first, memory as fallback). */
export function csrfToken(): string | null {
  return readCookie(CSRF_COOKIE) ?? csrfMemory;
}

/** True when this browser might hold a refresh cookie worth trying. */
export function mightHaveSession(): boolean {
  return state.status === "authenticated" || csrfToken() !== null;
}

/** Adopt a session returned by login, MFA, or refresh. */
export function startSession(session: SessionResponse, now = Date.now()): void {
  access = { value: session.access_token, expiresAt: now + session.expires_in * 1000 };
  csrfMemory = session.csrf_token;
  clearTimeout(refreshTimer);
  const delay = Math.max(session.expires_in * 1000 - REFRESH_LEAD_MS, 5_000);
  if (typeof window !== "undefined") {
    refreshTimer = setTimeout(() => void refreshSession(), delay);
  }
  emit({ status: "authenticated", user: session.user });
}

/** Forget the session locally (the server side is handled by logout/refresh). */
export function endSession(reason?: "expired" | "signed-out"): void {
  access = null;
  clearTimeout(refreshTimer);
  emit(reason ? { status: "anonymous", user: null, reason } : { status: "anonymous", user: null });
}

async function withLock<T>(task: () => Promise<T>): Promise<T> {
  // Serialise refreshes across tabs: two tabs rotating the same refresh token at
  // once would look like token theft and revoke the session.
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks?.request) return locks.request("federase-refresh", task);
  return task();
}

/** Silent refresh through the httpOnly cookie. Single-flight within a tab. */
export function refreshSession(fetchImpl: typeof fetch = fetch): Promise<RefreshOutcome> {
  if (inflight) return inflight;
  inflight = withLock(async (): Promise<RefreshOutcome> => {
    const csrf = csrfToken();
    if (!csrf) {
      endSession(state.status === "authenticated" ? "expired" : undefined);
      return "unauthenticated";
    }
    let response: Response;
    try {
      response = await fetchImpl(`${API_BASE_URL}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { "X-CSRF-Token": csrf },
      });
    } catch {
      return "unavailable";
    }
    if (response.ok) {
      startSession((await response.json()) as SessionResponse);
      return "ok";
    }
    if (response.status === 401 || response.status === 403) {
      endSession(state.status === "authenticated" ? "expired" : undefined);
      return "unauthenticated";
    }
    // Keep whatever state we had: a 429 is a pause, a 5xx a server problem.
    return response.status === 429 ? "rate-limited" : "unavailable";
  }).finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Revoke the session server-side (best effort) and forget it here. */
export async function logout(fetchImpl: typeof fetch = fetch): Promise<void> {
  const csrf = csrfToken();
  try {
    if (csrf) {
      await fetchImpl(`${API_BASE_URL}/auth/logout`, {
        method: "POST",
        credentials: "include",
        headers: { "X-CSRF-Token": csrf },
      });
    }
  } catch {
    // The local session is cleared regardless; the server copy expires on its own.
  } finally {
    csrfMemory = null;
    endSession("signed-out");
  }
}

/** Test hook: reset module state. */
export function __resetSessionForTests(): void {
  access = null;
  csrfMemory = null;
  clearTimeout(refreshTimer);
  inflight = null;
  state = SERVER_STATE;
}
