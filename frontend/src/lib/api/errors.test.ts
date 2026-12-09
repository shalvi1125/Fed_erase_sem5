import { describe, expect, it } from "vitest";

import { apiErrorFrom, describeError, StepUpCancelled } from "./errors";

describe("apiErrorFrom", () => {
  it("uses a string detail as the message", () => {
    const error = apiErrorFrom(new Response(null, { status: 409 }), {
      detail: "this hospital already has an active deletion request",
    });
    expect(error.status).toBe(409);
    expect(error.message).toBe("this hospital already has an active deletion request");
  });

  it("maps FastAPI validation errors to fields", () => {
    const error = apiErrorFrom(new Response(null, { status: 422 }), {
      detail: [
        { loc: ["body", "email"], msg: "String should have at least 3 characters", type: "string_too_short" },
        { loc: ["body", "message"], msg: "Value error, too long", type: "value_error" },
      ],
    });
    expect(error.fieldErrors).toEqual({ email: "String should have at least 3 characters", message: "too long" });
    expect(error.message).toBe("Some fields need attention.");
  });

  it("reads Retry-After and the step-up header", () => {
    expect(apiErrorFrom(new Response(null, { status: 429, headers: { "Retry-After": "12" } }), {}).retryAfter).toBe(12);
    expect(apiErrorFrom(new Response(null, { status: 429 }), {}).isRateLimited).toBe(true);
    const stepUp = apiErrorFrom(new Response(null, { status: 403, headers: { "X-Step-Up-Required": "true" } }), {});
    expect(stepUp.stepUpRequired).toBe(true);
  });

  it("falls back to a status message", () => {
    expect(apiErrorFrom(new Response(null, { status: 503 }), null).message).toMatch(/temporarily unavailable/);
  });
});

describe("describeError", () => {
  it("never shows details of unknown errors", () => {
    expect(describeError(new Error("internal detail"))).toBe("Something went wrong.");
    expect(describeError(new StepUpCancelled())).toBe("Identity check cancelled.");
  });
});
