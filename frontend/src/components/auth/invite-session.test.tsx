import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { __resetSessionForTests, getSnapshot, type SessionResponse, startSession } from "@/lib/auth/session";
import { json, mockFetch, requests, session } from "@/test/fetch";

import { AcceptInvite } from "./accept-invite";
import { LoginForm } from "./login-form";

const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), search: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: navigation.replace, push: navigation.push }),
  useSearchParams: () => navigation.search,
}));

const invitee = { id: "u2", email: "ada@example.test", role: "hospital_admin", hospital_id: "h1", mfa_enabled: false };
const paths = () => requests.map((r) => new URL(r.url).pathname);

function serve() {
  mockFetch((request) => {
    const path = new URL(request.url).pathname;
    if (path === "/auth/invitations/accept") return json(invitee);
    if (path === "/auth/logout") return new Response(null, { status: 204 });
    throw new Error(`unexpected ${request.method} ${path}`);
  });
}

async function accept() {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("New password"), "Grace-hopper-1906!");
  await user.type(screen.getByLabelText("Confirm password"), "Grace-hopper-1906!");
  await user.click(screen.getByRole("button", { name: "Accept invitation" }));
}

beforeEach(() => {
  __resetSessionForTests();
  navigation.replace.mockReset();
  navigation.search = new URLSearchParams();
  window.history.replaceState(null, "", "/invite#token=AbC_-123456789012345");
  serve();
});

describe("accepting an invitation", () => {
  it("signs out the account already signed in here, so the new one can sign in", async () => {
    startSession(session() as SessionResponse); // the admin who created the link
    render(<AcceptInvite />);
    expect((await screen.findByRole("note")).textContent).toContain("admin@example.test");

    await accept();

    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith("/login?invited=1"));
    expect(paths()).toEqual(["/auth/invitations/accept", "/auth/logout"]);
    expect(getSnapshot().status).toBe("anonymous");
  });

  it("goes straight to sign-in when nobody is signed in", async () => {
    render(<AcceptInvite />);
    await accept();
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith("/login?invited=1"));
    expect(screen.queryByRole("note")).toBeNull();
    expect(paths()).toEqual(["/auth/invitations/accept"]);
  });
});

describe("sign-in after an invitation", () => {
  it("never forwards silently into another signed-in account", async () => {
    navigation.search = new URLSearchParams("invited=1");
    startSession(session() as SessionResponse);
    render(<LoginForm />);

    const signOut = await screen.findByRole("button", { name: "Sign out and use the new account" });
    expect(navigation.replace).not.toHaveBeenCalled();
    await userEvent.setup().click(signOut);

    expect(await screen.findByLabelText("Email")).toBeTruthy();
    expect(paths()).toEqual(["/auth/logout"]);
    expect(getSnapshot().status).toBe("anonymous");
  });

  it("still forwards a signed-in user who just opens the sign-in page", async () => {
    startSession(session() as SessionResponse);
    render(<LoginForm />);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith("/app"));
  });
});
