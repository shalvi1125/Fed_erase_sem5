import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { json, mockFetch, session } from "@/test/fetch";

import { __resetSessionForTests, getSnapshot, type SessionResponse, startSession } from "../auth/session";
import { clearStepUp, registerStepUpRequester } from "../auth/step-up";
import { call } from "./client";
import { ApiError } from "./errors";

const asSession = (value: ReturnType<typeof session>) => value as SessionResponse;
const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
const fail = (status: number, detail: unknown, headers: Record<string, string> = {}) => ({
  error: { detail },
  response: new Response(null, { status, headers }),
});

beforeEach(() => {
  __resetSessionForTests();
  clearStepUp();
  document.cookie = "federase_csrf=csrf-cookie; path=/";
});
afterEach(() => {
  document.cookie = "federase_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
});

describe("call", () => {
  it("refreshes once on 401 and retries the request", async () => {
    startSession(asSession(session({ access_token: "old" })));
    mockFetch(() => json(session({ access_token: "new" })));
    const run = vi.fn().mockResolvedValueOnce(fail(401, "not authenticated")).mockResolvedValueOnce(ok({ fine: true }));
    await expect(call(run)).resolves.toEqual({ fine: true });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("surfaces the 401 when the refresh is rejected", async () => {
    startSession(asSession(session()));
    mockFetch(() => json({ detail: "expired" }, 401));
    const run = vi.fn().mockResolvedValue(fail(401, "not authenticated"));
    await expect(call(run)).rejects.toMatchObject({ status: 401 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(getSnapshot()).toMatchObject({ status: "anonymous", reason: "expired" });
  });

  it("does not refresh when refreshOn401 is false (login, MFA)", async () => {
    const run = vi.fn().mockResolvedValue(fail(401, "invalid email or password"));
    await expect(call(run, { refreshOn401: false })).rejects.toMatchObject({
      status: 401,
      message: "invalid email or password",
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("asks for step-up when the API requires it, then retries with the token", async () => {
    startSession(asSession(session()));
    const requester = vi.fn().mockResolvedValue("step-token");
    const unregister = registerStepUpRequester(requester);
    const run = vi
      .fn()
      .mockResolvedValueOnce(fail(403, "step-up authentication required", { "X-Step-Up-Required": "true" }))
      .mockResolvedValueOnce(ok({ submitted: true }));
    await expect(call(run)).resolves.toEqual({ submitted: true });
    expect(requester).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[1]![0]).toEqual({ "X-Step-Up-Token": "step-token" });
    unregister();
  });

  it("gets a step-up token up front for actions that always need one", async () => {
    startSession(asSession(session()));
    const unregister = registerStepUpRequester(() => Promise.resolve("fresh"));
    const run = vi.fn().mockResolvedValue(ok({}));
    await call(run, { stepUp: true });
    expect(run.mock.calls[0]![0]).toEqual({ "X-Step-Up-Token": "fresh" });
    unregister();
  });

  it("does not retry a plain 403 (insufficient role)", async () => {
    startSession(asSession(session()));
    const run = vi.fn().mockResolvedValue(fail(403, "insufficient role"));
    await expect(call(run)).rejects.toMatchObject({ status: 403, message: "insufficient role" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("turns thrown fetch errors into a network ApiError", async () => {
    const run = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const error = await call(run, { refreshOn401: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isNetwork).toBe(true);
  });
});
