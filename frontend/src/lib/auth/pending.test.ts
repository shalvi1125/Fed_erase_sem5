import { describe, expect, it } from "vitest";

import { clearPendingMfa, getPendingMfa, safeNext, setLoginHint, setPendingMfa, takeLoginHint } from "./pending";

describe("safeNext", () => {
  it.each([
    ["/app/deletions", "/app/deletions"],
    ["/app?x=1", "/app?x=1"],
    [null, "/app"],
    ["", "/app"],
    ["https://evil.example", "/app"],
    ["//evil.example", "/app"],
    ["/\\evil.example", "/app"],
    ["app", "/app"],
  ])("%s -> %s", (value, expected) => {
    expect(safeNext(value)).toBe(expected);
  });
});

describe("pending MFA", () => {
  it("expires after 4.5 minutes", () => {
    setPendingMfa({ mfaToken: "t", email: "a@b.c", kind: "verify", next: "/app" });
    const issued = getPendingMfa()!.issuedAt;
    expect(getPendingMfa(issued + 4 * 60_000)?.mfaToken).toBe("t");
    expect(getPendingMfa(issued + 5 * 60_000)).toBeNull();
    clearPendingMfa();
  });

  it("hands the login hint over once", () => {
    setLoginHint("new@example.test");
    expect(takeLoginHint()).toBe("new@example.test");
    expect(takeLoginHint()).toBeNull();
  });
});
