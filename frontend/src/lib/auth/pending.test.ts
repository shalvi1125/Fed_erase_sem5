import { describe, expect, it } from "vitest";

import {
  __forgetPendingInMemoryForTests,
  clearPendingMfa,
  getPendingMfa,
  safeNext,
  setLoginHint,
  setPendingMfa,
  takeLoginHint,
} from "./pending";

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

  it("survives a reload of the tab (sessionStorage) until it expires", () => {
    setPendingMfa({ mfaToken: "t2", email: "a@b.c", kind: "verify", next: "/app/models" });
    const issued = getPendingMfa()!.issuedAt;
    __forgetPendingInMemoryForTests(); // what a reload does to module memory
    const restored = getPendingMfa(issued + 60_000);
    expect(restored).toMatchObject({ mfaToken: "t2", kind: "verify", next: "/app/models" });
    // one object per read, as useSyncExternalStore needs
    expect(getPendingMfa(issued + 61_000)).toBe(restored);
    __forgetPendingInMemoryForTests();
    expect(getPendingMfa(issued + 5 * 60_000)).toBeNull();
    expect(window.sessionStorage.getItem("federase.pending-mfa")).toBeNull();
  });

  it("is gone from storage once cleared, and ignores a tampered entry", () => {
    setPendingMfa({ mfaToken: "t3", email: "a@b.c", kind: "enrol", next: "/app" });
    clearPendingMfa();
    __forgetPendingInMemoryForTests();
    expect(getPendingMfa()).toBeNull();
    window.sessionStorage.setItem("federase.pending-mfa", JSON.stringify({ mfaToken: 1 }));
    __forgetPendingInMemoryForTests();
    expect(getPendingMfa()).toBeNull();
    expect(window.sessionStorage.getItem("federase.pending-mfa")).toBeNull();
  });

  it("hands the login hint over once", () => {
    setLoginHint("new@example.test");
    expect(takeLoginHint()).toBe("new@example.test");
    expect(takeLoginHint()).toBeNull();
  });
});
