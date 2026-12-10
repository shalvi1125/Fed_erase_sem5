"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useForm } from "react-hook-form";

import { Button, ButtonLink } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { EmptyState, LoadingState } from "@/components/ui/states";
import { api, call } from "@/lib/api/client";
import { setLoginHint } from "@/lib/auth/pending";
import { logout, mightHaveSession, refreshSession } from "@/lib/auth/session";
import { useSession } from "@/lib/hooks";
import { roleLabel } from "@/lib/roles";

import { FormError, type FormFailure, failureFrom, useLimited } from "./rate-limit";
import { type AcceptInviteValues, acceptInviteSchema } from "./schemas";

/** Shown when the invitation is opened in a browser that is signed in to another account. */
export function SignedInHere({ email, role }: { email: string; role: string }) {
  return (
    <p role="note" className="rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-[13px] leading-relaxed text-warning">
      This browser is signed in as <span className="font-medium text-text">{email}</span> ({roleLabel(role)}). Accepting this invitation signs that
      account out here, so the new account can sign in. To keep both signed in, open the invitation in a private window or another browser.
    </p>
  );
}

/** Read `#token=...` once and scrub it from the address bar and history entry. */
export function readInviteToken(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("token")?.trim();
  return token && /^[A-Za-z0-9_-]{16,512}$/.test(token) ? token : null;
}

/**
 * The token, captured from the fragment on first read and kept for this page load
 * (the fragment itself is scrubbed right after). A new link with a fragment wins.
 */
let captured: string | null = null;
function currentToken(): string | null {
  if (window.location.hash) captured = readInviteToken(window.location.hash);
  return captured;
}
const noSubscription = () => () => undefined;

export function AcceptInvite() {
  const router = useRouter();
  const session = useSession();
  const token = useSyncExternalStore<string | null | undefined>(noSubscription, currentToken, () => undefined);
  const [failure, setFailure] = useState<FormFailure>(null);
  const limited = useLimited(failure);
  const schema = useMemo(() => acceptInviteSchema(null), []);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<AcceptInviteValues>({ resolver: zodResolver(schema), defaultValues: { password: "", confirm: "" } });

  useEffect(() => {
    // The token travels in the fragment, so it never reaches a server log; drop it now.
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  // Find out whether this browser is already signed in (often the admin who made the link).
  useEffect(() => {
    if (session.status === "unknown" && mightHaveSession()) void refreshSession();
  }, [session.status]);

  if (token === undefined) return <LoadingState rows={2} />;
  if (token === null) {
    return (
      <EmptyState title="This invitation link is incomplete">
        <p>Open the full link from your invitation. Each link works once; ask a platform admin for a new one if needed.</p>
      </EmptyState>
    );
  }

  const send = async ({ password }: AcceptInviteValues) => {
    setFailure(null);
    try {
      const user = await call(
        (headers) => api.POST("/auth/invitations/accept", { body: { token, password }, headers }),
        { refreshOn401: false },
      );
      captured = null;
      // The new account signs in next. A session already open in this browser would
      // otherwise carry on as that account (the login page forwards signed-in users).
      if (mightHaveSession()) await logout();
      setLoginHint(user.email);
      router.replace("/login?invited=1");
    } catch (error) {
      setFailure(failureFrom(error));
    }
  };

  const signedIn = session.status === "authenticated" ? session.user : null;
  return (
    <form noValidate onSubmit={(event) => void handleSubmit(send)(event)} className="space-y-4">
      {signedIn ? <SignedInHere email={signedIn.email} role={signedIn.role} /> : null}
      <TextField
        label="New password"
        type="password"
        autoComplete="new-password"
        hint="12-128 characters, at least 5 different characters, and not containing your email name."
        error={errors.password?.message}
        {...register("password")}
      />
      <TextField label="Confirm password" type="password" autoComplete="new-password" error={errors.confirm?.message} {...register("confirm")} />
      <FormError failure={failure} />
      <Button type="submit" size="lg" className="w-full" disabled={isSubmitting || limited}>
        {isSubmitting ? "Creating your account…" : "Accept invitation"}
      </Button>
      <p className="text-center text-[12.5px] text-text-dim">
        Already accepted?{" "}
        <ButtonLink href="/login" variant="ghost" size="sm" className="ml-1">
          Sign in
        </ButtonLink>
      </p>
    </form>
  );
}
