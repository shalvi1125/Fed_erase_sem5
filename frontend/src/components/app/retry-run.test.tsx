import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetSessionForTests, type SessionResponse, startSession } from "@/lib/auth/session";
import { clearStepUp, registerStepUpRequester } from "@/lib/auth/step-up";
import { json, mockFetch, requests, session } from "@/test/fetch";

import { RetryRun } from "./retry-run";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

const view = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RetryRun requestId="req-1" />
    </QueryClientProvider>,
  );

let unregister: () => void = () => {};
beforeEach(() => {
  __resetSessionForTests();
  clearStepUp();
  push.mockReset();
  startSession(session() as SessionResponse);
  unregister = registerStepUpRequester(() => Promise.resolve("step-token"));
});
afterEach(() => {
  unregister();
  __resetSessionForTests();
});

describe("RetryRun", () => {
  it("runs the request again with a step-up token, then opens the new run", async () => {
    mockFetch(() => json({ id: "req-1", status: "approved", unlearn_job_id: "job-2" }));
    view();
    fireEvent.click(screen.getByRole("button", { name: /Run it again/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/unlearning/job-2"));
    const sent = requests.find((r) => r.url.endsWith("/deletion-requests/req-1/retry"));
    expect(sent?.method).toBe("POST");
    expect(sent?.headers.get("X-Step-Up-Token")).toBe("step-token");
  });

  it("shows why the API refused, and stays on the page", async () => {
    mockFetch(() => json({ detail: "the active model changed since this request was approved; request again" }, 409));
    view();
    fireEvent.click(screen.getByRole("button", { name: /Run it again/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("active model changed");
    expect(push).not.toHaveBeenCalled();
  });
});
