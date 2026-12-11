import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { json, mockFetch, requests, session } from "@/test/fetch";

import {
  __resetSessionForTests,
  getAccessToken,
  getSnapshot,
  logout,
  readCookie,
  refreshSession,
  type SessionResponse,
  startSession,
} from "./session";

const asSession = (value: ReturnType<typeof session>) => value as SessionResponse;

function setCsrfCookie(value: string | null) {
  document.cookie =
    value === null ? "federase_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/" : `federase_csrf=${value}; path=/`;
}

beforeEach(() => {
  __resetSessionForTests();
  setCsrfCookie("csrf-cookie");
});
afterEach(() => setCsrfCookie(null));

describe("refreshSession", () => {
  it("adopts the new session and sends the CSRF token from the cookie", async () => {
    mockFetch(() => json(session()));
    await expect(refreshSession()).resolves.toBe("ok");
    expect(getSnapshot().status).toBe("authenticated");
    expect(getAccessToken()).toBe("access-1");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("http://localhost:8000/auth/refresh");
    expect(requests[0]!.headers.get("X-CSRF-Token")).toBe("csrf-cookie");
    expect(requests[0]!.credentials).toBe("include");
  });

  it("is single-flight: concurrent callers share one request", async () => {
    let release: (response: Response) => void = () => undefined;
    mockFetch(() => new Promise<Response>((resolve) => (release = resolve)));
    const a = refreshSession();
    const b = refreshSession();
    expect(a).toBe(b);
    await new Promise((resolve) => setTimeout(resolve, 0));
    release(json(session()));
    await expect(Promise.all([a, b])).resolves.toEqual(["ok", "ok"]);
    expect(requests).toHaveLength(1);
  });

  it("ends an authenticated session as expired when the server rejects the refresh", async () => {
    startSession(asSession(session()));
    mockFetch(() => json({ detail: "refresh token reuse detected" }, 401));
    await expect(refreshSession()).resolves.toBe("unauthenticated");
    expect(getSnapshot()).toEqual({ status: "anonymous", user: null, reason: "expired" });
    expect(getAccessToken()).toBeNull();
  });

  it("keeps state on network errors and 5xx (unavailable) and on 429 (rate-limited)", async () => {
    const cases: [() => Response | Promise<Response>, string][] = [
      [() => Promise.reject(new TypeError("offline")), "unavailable"],
      [() => json({ detail: "slow down" }, 429, { "Retry-After": "5" }), "rate-limited"],
      [() => json({ detail: "boom" }, 503), "unavailable"],
    ];
    for (const [respond, outcome] of cases) {
      __resetSessionForTests();
      mockFetch(respond);
      await expect(refreshSession()).resolves.toBe(outcome);
      expect(getSnapshot().status).toBe("unknown");
    }
  });

  it("does not call the API without a CSRF token", async () => {
    setCsrfCookie(null);
    mockFetch(() => json(session()));
    await expect(refreshSession()).resolves.toBe("unauthenticated");
    expect(requests).toHaveLength(0);
    expect(getSnapshot()).toEqual({ status: "anonymous", user: null });
  });
});

describe("session helpers", () => {
  it("treats a token within 5 s of expiry as absent", () => {
    const now = 1_000_000;
    startSession(asSession(session({ expires_in: 60 })), now);
    expect(getAccessToken(now + 54_000)).toBe("access-1");
    expect(getAccessToken(now + 56_000)).toBeNull();
  });

  it("logout clears the session even if the API is unreachable", async () => {
    startSession(asSession(session()));
    mockFetch(() => Promise.reject(new TypeError("offline")));
    await logout();
    expect(getSnapshot()).toEqual({ status: "anonymous", user: null, reason: "signed-out" });
  });

  it("reads cookies by exact name", () => {
    expect(readCookie("b", "a=1; b=two%20words; bb=3")).toBe("two words");
    expect(readCookie("c", "a=1")).toBeNull();
  });
});
