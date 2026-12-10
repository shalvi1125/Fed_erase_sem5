import { fireEvent, render, screen } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import { beforeAll, describe, expect, it } from "vitest";

import { JourneyFlow } from "@/components/dashboards/journey";
import { type DeletionLike, type JobLike, platformJourney } from "@/lib/journey";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const job = (id: string, type: string, status: string): JobLike => ({ id, type, status, created_at: "2026-12-10T10:00:00Z" });
const request = (status: string, unlearn_job_id: string | null = null): DeletionLike => ({
  id: `r-${status}`,
  status,
  unlearn_job_id,
  created_at: "2026-12-10T11:00:00Z",
});
const accepted = { role: "hospital_admin", used_at: "2026-12-10T09:00:00Z", expires_at: "2026-12-13T09:00:00Z" };

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

describe("JourneyFlow", () => {
  it("draws one node per step and details only the step to do now", () => {
    const steps = platformJourney({
      jobs: [job("t1", "fl_training", "succeeded")],
      hasActiveModel: true,
      derivedVersions: 0,
      invitations: [accepted],
      deletions: [request("submitted")],
      now: NOW,
    });
    render(<JourneyFlow steps={steps} viewer="platform_admin" />);

    const nodes = screen.getAllByRole("button", { name: /^Step \d of 6/ });
    expect(nodes).toHaveLength(6);
    expect(screen.getByRole("button", { name: /^Step 4 of 6: Approve the request\. Next\. You\./ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Approve the request")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Review the request/ }).getAttribute("href")).toBe("/app/deletions");
    // Only the selected step's sentence is shown, not all six.
    expect(screen.queryByText("A trained global model is active.")).toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("3 of 6 steps done");
  });

  it("shows another step's details when its node is selected, and goes back", async () => {
    const steps = platformJourney({
      jobs: [job("t1", "fl_training", "succeeded")],
      hasActiveModel: true,
      derivedVersions: 0,
      invitations: [accepted],
      deletions: [request("submitted")],
      now: NOW,
    });
    render(<JourneyFlow steps={steps} viewer="platform_admin" />);

    fireEvent.click(screen.getByRole("button", { name: /^Step 1 of 6/ }));
    expect(await screen.findByText("A trained global model is active.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /View models/ }).getAttribute("href")).toBe("/app/models");

    fireEvent.click(screen.getByRole("button", { name: /Back to the next step/ }));
    expect(await screen.findByRole("link", { name: /Review the request/ })).toBeTruthy();
  });

  it("names who does each step from the viewer's side", () => {
    const steps = platformJourney({ jobs: [], hasActiveModel: false, derivedVersions: 0, invitations: [], deletions: [], now: NOW });
    render(<JourneyFlow steps={steps} viewer="platform_admin" />);
    expect(screen.getByRole("button", { name: /^Step 3 of 6: A hospital requests deletion\. Waiting\. Hospital admin\./ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Step 5 of 6: .*Automatic\./ })).toBeTruthy();
  });

  it("animates the step to do now: a pulse on its node and a flow along the link into it", () => {
    const steps = platformJourney({
      jobs: [job("t1", "fl_training", "succeeded")],
      hasActiveModel: true,
      derivedVersions: 0,
      invitations: [accepted],
      deletions: [request("submitted")],
      now: NOW,
    });
    const { container } = render(<JourneyFlow steps={steps} viewer="platform_admin" />);
    expect(container.querySelectorAll("[data-loop='pulse']")).toHaveLength(1);
    // One flowing dot per layout (row on wide screens, column on narrow ones).
    expect(container.querySelectorAll("[data-loop='flow']")).toHaveLength(2);
  });

  it("sums up a finished cycle with links to the Theater and the models", () => {
    const steps = platformJourney({
      jobs: [job("t1", "fl_training", "succeeded"), job("u1", "unlearn", "succeeded")],
      hasActiveModel: true,
      derivedVersions: 1,
      invitations: [accepted],
      deletions: [request("completed", "u1")],
      now: NOW,
    });
    render(<JourneyFlow steps={steps} viewer="platform_admin" />);
    expect(screen.getByText("The full cycle is complete.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Replay in the Theater/ }).getAttribute("href")).toBe("/unlearning/u1");
    expect(screen.getByRole("link", { name: /View model versions/ }).getAttribute("href")).toBe("/app/models");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("6 of 6 steps done");
  });
});
