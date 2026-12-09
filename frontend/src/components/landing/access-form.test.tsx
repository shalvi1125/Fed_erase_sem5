import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { json, mockFetch, requests } from "@/test/fetch";

import { AccessForm } from "./access-form";
import { accessRequestSchema } from "./access-schema";

const VALID = { name: "Ada", email: "ada@example.test", organization: "Example Lab", message: "Evaluate unlearning." };

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Name"), VALID.name);
  await user.type(screen.getByLabelText("Work email"), VALID.email);
  await user.type(screen.getByLabelText("Organization"), VALID.organization);
  await user.type(screen.getByLabelText("What would you like to evaluate?"), VALID.message);
}

describe("accessRequestSchema", () => {
  it("mirrors the backend limits", () => {
    expect(accessRequestSchema.safeParse(VALID).success).toBe(true);
    expect(accessRequestSchema.safeParse({ ...VALID, name: "   " }).success).toBe(false);
    expect(accessRequestSchema.safeParse({ ...VALID, email: "not-an-email" }).success).toBe(false);
    expect(accessRequestSchema.safeParse({ ...VALID, organization: "x".repeat(201) }).success).toBe(false);
    expect(accessRequestSchema.safeParse({ ...VALID, message: "x".repeat(4001) }).success).toBe(false);
  });
});

describe("AccessForm", () => {
  it("validates before sending anything", async () => {
    const user = userEvent.setup();
    mockFetch(() => json({ status: "received" }, 202));
    render(<AccessForm />);
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText("Tell us your name.")).toBeTruthy();
    expect(requests).toHaveLength(0);
  });

  it("posts to /public/access-requests and shows success", async () => {
    const user = userEvent.setup();
    mockFetch(() => json({ status: "received" }, 202));
    render(<AccessForm />);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText(/A platform admin reviews each request/)).toBeTruthy();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.url).toBe("http://localhost:8000/public/access-requests");
    expect(await requests[0]!.json()).toEqual(VALID);
  });

  it("shows server field errors (422)", async () => {
    const user = userEvent.setup();
    mockFetch(() => json({ detail: [{ loc: ["body", "email"], msg: "email is not accepted", type: "value_error" }] }, 422));
    render(<AccessForm />);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText("email is not accepted")).toBeTruthy();
  });

  it("shows a countdown and disables sending when rate-limited (429)", async () => {
    const user = userEvent.setup();
    mockFetch(() => json({ detail: "rate limit exceeded" }, 429, { "Retry-After": "42" }));
    render(<AccessForm />);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText(/Try again in 4[12]s/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send request" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("reports an unreachable API", async () => {
    const user = userEvent.setup();
    mockFetch(() => Promise.reject(new TypeError("Failed to fetch")));
    render(<AccessForm />);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(screen.getByText(/Can't reach the FedErase API/)).toBeTruthy());
  });
});
