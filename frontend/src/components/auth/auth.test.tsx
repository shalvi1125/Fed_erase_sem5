import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { StepUpCancelled } from "@/lib/api/errors";
import { __resetSessionForTests, type SessionResponse, startSession } from "@/lib/auth/session";
import { clearStepUp, obtainStepUp } from "@/lib/auth/step-up";
import { json, mockFetch, requests, session } from "@/test/fetch";

import { readInviteToken } from "./accept-invite";
import { codeSchema, passwordProblems } from "./schemas";
import { StepUpHost } from "./step-up-modal";

describe("auth schemas", () => {
  it("mirrors the backend password policy", () => {
    expect(passwordProblems("short", null)).toMatch(/12/);
    expect(passwordProblems("aaaaaaaaaaaaaaaa", null)).toMatch(/5 different/);
    expect(passwordProblems("Grace-hopper-1906!", "hopper@example.test")).toMatch(/email name/);
    expect(passwordProblems("Grace-hopper-1906!", "ada@example.test")).toBeNull();
    expect(passwordProblems("Grace-hopper-1906!", "ab@example.test")).toBeNull();
  });

  it("accepts 6-digit codes, ignoring spaces", () => {
    expect(codeSchema.parse({ code: "123 456" })).toEqual({ code: "123456" });
    expect(codeSchema.safeParse({ code: "12345" }).success).toBe(false);
    expect(codeSchema.safeParse({ code: "12345a" }).success).toBe(false);
  });

  it("reads only a well-formed invitation token from the fragment", () => {
    expect(readInviteToken("#token=AbC_-123456789012345")).toBe("AbC_-123456789012345");
    expect(readInviteToken("#token=short")).toBeNull();
    expect(readInviteToken("#token=<script>alert(1)</script>xxxxxxxx")).toBeNull();
    expect(readInviteToken("")).toBeNull();
  });
});

describe("step-up modal", () => {
  beforeEach(() => {
    __resetSessionForTests();
    clearStepUp();
    startSession(session() as SessionResponse);
  });

  function renderHost() {
    const client = new QueryClient();
    return render(
      <QueryClientProvider client={client}>
        <StepUpHost />
      </QueryClientProvider>,
    );
  }

  it("opens on demand, posts password + code, and resolves with the token", async () => {
    const user = userEvent.setup();
    mockFetch(() => json({ step_up_token: "step-1", expires_in: 300 }));
    renderHost();
    let token: Promise<string> = Promise.resolve("");
    act(() => {
      token = obtainStepUp();
    });
    expect(await screen.findByRole("dialog", { name: "Confirm it's you" })).toBeTruthy();
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.type(screen.getByLabelText("Authenticator code"), "123456");
    await user.click(screen.getByRole("button", { name: /Confirm/ }));
    await expect(token).resolves.toBe("step-1");
    expect(requests[0]!.url).toBe("http://localhost:8000/auth/step-up");
    expect(await requests[0]!.json()).toEqual({ password: "correct horse battery", code: "123456" });
    // The token is cached for the next sensitive action.
    await expect(obtainStepUp()).resolves.toBe("step-1");
  });

  it("explains a wrong password or code and stays open", async () => {
    const user = userEvent.setup();
    mockFetch(() => json({ detail: "step-up failed" }, 403));
    renderHost();
    act(() => void obtainStepUp().catch(() => undefined));
    await user.type(await screen.findByLabelText("Password"), "wrong password!!");
    await user.type(screen.getByLabelText("Authenticator code"), "000000");
    await user.click(screen.getByRole("button", { name: /Confirm/ }));
    expect(await screen.findByText(/didn't match/)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("rejects with StepUpCancelled when closed", async () => {
    const user = userEvent.setup();
    renderHost();
    let token: Promise<string> = Promise.resolve("");
    act(() => {
      token = obtainStepUp();
      token.catch(() => undefined); // observed below; avoid an "unhandled" report meanwhile
    });
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await expect(token).rejects.toBeInstanceOf(StepUpCancelled);
  });
});
