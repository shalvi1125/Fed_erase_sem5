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

import { FormError, type FormFailure, failureFrom, useLimited } from "./rate-limit";
import { type AcceptInviteValues, acceptInviteSchema } from "./schemas";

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
      setLoginHint(user.email);
      router.replace("/login?invited=1");
    } catch (error) {
      setFailure(failureFrom(error));
    }
  };

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(send)(event)} className="space-y-4">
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
