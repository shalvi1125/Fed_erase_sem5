"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { ArrowRight } from "@/components/ui/icons";
import { Spinner } from "@/components/ui/states";
import { api, call } from "@/lib/api/client";
import { safeNext, setPendingMfa, takeLoginHint } from "@/lib/auth/pending";
import { mightHaveSession, refreshSession, startSession } from "@/lib/auth/session";
import { useSession } from "@/lib/hooks";

import { FormError, type FormFailure, failureFrom, useLimited } from "./rate-limit";
import { type LoginValues, loginSchema } from "./schemas";

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const session = useSession();
  const [failure, setFailure] = useState<FormFailure>(null);
  const limited = useLimited(failure);
  const {
    register,
    handleSubmit,
    setValue,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({ resolver: zodResolver(loginSchema), defaultValues: { email: "", password: "" } });

  useEffect(() => {
    const hint = takeLoginHint();
    if (hint) {
      setValue("email", hint);
      setFocus("password");
    }
  }, [setValue, setFocus]);

  // Already signed in (or restorable from the refresh cookie): go straight on.
  useEffect(() => {
    if (session.status === "authenticated") router.replace(next);
    else if (session.status === "unknown" && mightHaveSession()) void refreshSession();
  }, [session.status, next, router]);

  const send = async (values: LoginValues) => {
    setFailure(null);
    try {
      const result = await call((headers) => api.POST("/auth/login", { body: values, headers }), { refreshOn401: false });
      if (result.status === "authenticated" && result.session) {
        startSession(result.session);
        router.replace(next);
      } else if (result.mfa_token) {
        setPendingMfa({
          mfaToken: result.mfa_token,
          email: values.email,
          kind: result.status === "mfa_enrollment_required" ? "enrol" : "verify",
          next,
        });
        router.push(result.status === "mfa_enrollment_required" ? "/mfa/enrol" : "/login/mfa");
      } else {
        setFailure({ message: "The server sent an unexpected response. Try again.", until: null });
      }
    } catch (error) {
      setFailure(failureFrom(error, { 401: "Email or password is incorrect." }));
    }
  };

  const invited = params.get("invited") === "1";
  return (
    <form noValidate onSubmit={(event) => void handleSubmit(send)(event)} className="space-y-4">
      {invited ? (
        <p role="status" className="rounded-xl border border-success/30 bg-success/10 px-3 py-2 text-[13px] text-success">
          Your account is ready. Sign in to set up your authenticator.
        </p>
      ) : null}
      <TextField label="Email" type="email" autoComplete="username" error={errors.email?.message} {...register("email")} />
      <TextField
        label="Password"
        type="password"
        autoComplete="current-password"
        error={errors.password?.message}
        {...register("password")}
      />
      <FormError failure={failure} />
      <Button type="submit" size="lg" className="w-full" disabled={isSubmitting || limited}>
        {isSubmitting ? <Spinner label="Signing in" /> : null}
        {isSubmitting ? "Signing in…" : "Sign in"}
        {isSubmitting ? null : <ArrowRight size={16} />}
      </Button>
      <p className="text-center text-[13px] text-text-muted">
        No account?{" "}
        <Link href="/#request-access" className="text-glow-300 hover:text-glow-100">
          Request access
        </Link>
      </p>
    </form>
  );
}
