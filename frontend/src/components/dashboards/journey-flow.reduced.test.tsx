import { render } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import { beforeAll, describe, expect, it } from "vitest";

import { JourneyFlow } from "@/components/dashboards/journey";
import { platformJourney } from "@/lib/journey";

// Its own file: framer-motion reads prefers-reduced-motion once per module instance.
beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

describe("JourneyFlow with reduced motion", () => {
  it("draws no looping pulse, spin or flow, and keeps every step and the next action", () => {
    const steps = platformJourney({
      jobs: [{ id: "t1", type: "fl_training", status: "running", created_at: "2026-12-10T10:00:00Z" }],
      hasActiveModel: false,
      derivedVersions: 0,
      invitations: [],
      deletions: [],
      now: Date.parse("2026-12-10T12:00:00Z"),
    });
    const { container, getAllByRole, getByRole } = render(<JourneyFlow steps={steps} viewer="platform_admin" />);
    expect(container.querySelectorAll("[data-loop]")).toHaveLength(0);
    expect(getAllByRole("button", { name: /^Step \d of 6/ })).toHaveLength(6);
    expect(getByRole("link", { name: /Watch training progress/ }).getAttribute("href")).toBe("/app/jobs/t1");
  });
});
