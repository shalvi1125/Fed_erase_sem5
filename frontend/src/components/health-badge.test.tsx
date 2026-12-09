import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { json, mockFetch } from "@/test/fetch";

import { HealthBadge, healthView } from "./health-badge";

const healthy = {
  status: "ok" as const,
  version: "0.4.0",
  checks: { database: { status: "ok" as const, latency_ms: 2 }, redis: { status: "ok" as const, latency_ms: 1 } },
};
const degraded = {
  ...healthy,
  status: "unavailable" as const,
  checks: { ...healthy.checks, redis: { status: "error" as const, latency_ms: 0, error: "ConnectionError" } },
};

function renderBadge() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <HealthBadge />
    </QueryClientProvider>,
  );
}

describe("healthView", () => {
  it("maps the /health body to what the badge shows", () => {
    expect(healthView(undefined, false)).toEqual({ kind: "checking" });
    expect(healthView(undefined, true)).toEqual({ kind: "unreachable" });
    expect(healthView(healthy, false)).toEqual({ kind: "operational", version: "0.4.0" });
    expect(healthView(degraded, false)).toEqual({ kind: "degraded", version: "0.4.0", failing: ["Redis"] });
  });
});

describe("HealthBadge", () => {
  it("shows operational from a real 200 response", async () => {
    mockFetch(() => json(healthy));
    renderBadge();
    expect(await screen.findByText("All systems operational")).toBeTruthy();
  });

  it("names the failing dependency from a 503 response", async () => {
    mockFetch(() => json(degraded, 503));
    renderBadge();
    expect(await screen.findByText("Degraded: Redis unavailable")).toBeTruthy();
  });

  it("says when the API can't be reached", async () => {
    mockFetch(() => Promise.reject(new TypeError("Failed to fetch")));
    renderBadge();
    expect(await screen.findByText("API unreachable")).toBeTruthy();
  });
});
