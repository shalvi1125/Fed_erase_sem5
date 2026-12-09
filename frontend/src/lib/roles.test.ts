import { describe, expect, it } from "vitest";

import { meterSegments } from "./scroll";
import { canOpen, navFor } from "./roles";

const labels = (role: string) => navFor(role).map((item) => item.label);

describe("role-aware navigation", () => {
  it("shows Audit to every role (hospital admins see their own trail) and Admin to platform admins only", () => {
    expect(labels("platform_admin")).toEqual(["Overview", "Models", "Jobs", "Deletions", "Audit", "Admin"]);
    expect(labels("auditor")).toEqual(["Overview", "Models", "Jobs", "Deletions", "Audit"]);
    expect(labels("hospital_admin")).toEqual(["Overview", "Models", "Jobs", "Deletions", "Audit"]);
    expect(labels("somebody")).toEqual([]);
  });

  it("guards nested paths by their section", () => {
    expect(canOpen("hospital_admin", "/app/deletions")).toBe(true);
    expect(canOpen("hospital_admin", "/app/admin")).toBe(false);
    expect(canOpen("hospital_admin", "/app/audit")).toBe(true);
    for (const role of ["platform_admin", "hospital_admin", "auditor"]) expect(canOpen(role, "/unlearning/abc")).toBe(true);
    expect(canOpen("auditor", "/app/audit")).toBe(true);
    expect(canOpen("auditor", "/app/admin/anything")).toBe(false);
    expect(canOpen("platform_admin", "/app/admin")).toBe(true);
  });
});

describe("meterSegments", () => {
  it("maps progress to 0-10 lit segments", () => {
    expect(meterSegments(0)).toBe(0);
    expect(meterSegments(0.01)).toBe(1);
    expect(meterSegments(0.57)).toBe(6);
    expect(meterSegments(1)).toBe(10);
    expect(meterSegments(1.4)).toBe(10);
    expect(meterSegments(-1)).toBe(0);
  });
});
