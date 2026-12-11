import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetSessionForTests, CSRF_COOKIE } from "@/lib/auth/session";
import { json, mockFetch, session } from "@/test/fetch";

import { RATE_LIMIT_RETRY_MS, RequireAuth } from "./require-auth";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/models",
}));

const app = <RequireAuth>{(user) => <p>signed in as {user.email}</p>}</RequireAuth>;

beforeEach(() => {
  __resetSessionForTests();
  document.cookie = `${CSRF_COOKIE}=csrf-1; path=/`;
});

afterEach(() => {
  vi.useRealTimers();
  document.cookie = `${CSRF_COOKIE}=; max-age=0; path=/`;
  __resetSessionForTests();
});

describe("RequireAuth on a page load", () => {
  it("on 429 says the API is pausing (not that it is down), then retries on its own", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let calls = 0;
    mockFetch(() => (++calls === 1 ? json({ detail: "too many requests" }, 429, { "Retry-After": "60" }) : json(session())));
    render(app);
    expect(await screen.findByText("Too many page loads in a short time")).toBeTruthy();
    expect(screen.queryByText(/reach the FedErase API/)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RATE_LIMIT_RETRY_MS);
    });
    expect(await screen.findByText("signed in as admin@example.test")).toBeTruthy();
    expect(calls).toBe(2);
  });

  it("on a network error says the API can't be reached and offers a retry", async () => {
    mockFetch(() => Promise.reject(new TypeError("offline")));
    render(app);
    expect(await screen.findByText(/reach the FedErase API/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
