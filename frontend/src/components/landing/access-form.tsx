"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";

import { Button } from "@/components/ui/button";
import { TextArea, TextField } from "@/components/ui/field";
import { Alert, Check } from "@/components/ui/icons";
import { retryDeadline, useCountdown } from "@/components/auth/rate-limit";
import { Spinner } from "@/components/ui/states";
import { api, call } from "@/lib/api/client";
import { ApiError, describeError } from "@/lib/api/errors";

import { ACCESS_FIELDS, type AccessRequestValues, accessRequestSchema } from "./access-schema";

type Outcome = { kind: "idle" } | { kind: "success" } | { kind: "error"; message: string } | { kind: "limited"; until: number };

/** The landing page's request-access form; posts to `POST /public/access-requests`. */
export function AccessForm() {
  const [outcome, setOutcome] = useState<Outcome>({ kind: "idle" });
  const {
    register,
    handleSubmit,
    setError,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<AccessRequestValues>({
    resolver: zodResolver(accessRequestSchema),
    defaultValues: { name: "", email: "", organization: "", message: "" },
  });
  const secondsLeft = useCountdown(outcome.kind === "limited" ? outcome.until : null);
  const limited = outcome.kind === "limited" && secondsLeft > 0;

  const send = async (values: AccessRequestValues) => {
    setOutcome({ kind: "idle" });
    try {
      await call((headers) => api.POST("/public/access-requests", { body: values, headers }), { refreshOn401: false });
      reset();
      setOutcome({ kind: "success" });
    } catch (error) {
      if (error instanceof ApiError && error.isRateLimited) {
        setOutcome({ kind: "limited", until: retryDeadline(error.retryAfter) });
        return;
      }
      if (error instanceof ApiError && Object.keys(error.fieldErrors).length > 0) {
        for (const field of ACCESS_FIELDS) {
          const message = error.fieldErrors[field];
          if (message) setError(field, { message });
        }
      }
      setOutcome({ kind: "error", message: describeError(error) });
    }
  };

  if (outcome.kind === "success") {
    return (
      <div role="status" className="flex flex-col items-center text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-success/15 text-success shadow-[0_0_30px_rgb(92_242_181/0.35)]">
          <Check size={22} />
        </span>
        <h3 className="mt-4 text-[24px] tracking-tight">
          Request <span className="accent text-glow-100">received</span>
        </h3>
        <p className="mt-2 max-w-[34ch] text-[14px] text-text-muted">
          A platform admin reviews each request. If it&rsquo;s approved, the admin sends you a one-time invitation
          link. FedErase itself sends no email.
        </p>
        <Button variant="ghost" size="sm" className="mt-5" onClick={() => setOutcome({ kind: "idle" })}>
          Send another request
        </Button>
      </div>
    );
  }

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(send)(event)} aria-labelledby="access-form-title" className="w-full">
      <h3 id="access-form-title" className="text-center text-[clamp(22px,2.2vw,30px)] tracking-tight">
        Request <span className="accent text-glow-100">access</span>
      </h3>
      <p className="mt-1 text-center text-[12.5px] text-text-muted">All fields are required.</p>
      <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextField label="Name" autoComplete="name" error={errors.name?.message} {...register("name")} />
        <TextField label="Work email" type="email" autoComplete="email" error={errors.email?.message} {...register("email")} />
        <TextField
          label="Organization"
          autoComplete="organization"
          className="sm:col-span-2"
          error={errors.organization?.message}
          {...register("organization")}
        />
        <TextArea
          label="What would you like to evaluate?"
          rows={3}
          className="sm:col-span-2"
          error={errors.message?.message}
          {...register("message")}
        />
      </div>
      <div aria-live="polite" className="mt-3 min-h-5 text-center text-[13px]">
        {outcome.kind === "error" ? (
          <p role="alert" className="inline-flex items-center gap-1.5 text-danger">
            <Alert size={14} /> {outcome.message}
          </p>
        ) : limited ? (
          <p role="alert" className="text-warning">
            Too many requests from this network. Try again in {secondsLeft}s.
          </p>
        ) : null}
      </div>
      <div className="mt-2 flex justify-center">
        <Button type="submit" variant="light" size="lg" className="min-w-[220px]" disabled={isSubmitting || limited}>
          {isSubmitting ? (
            <>
              <Spinner label="Sending" /> Sending&hellip;
            </>
          ) : (
            "Send request"
          )}
        </Button>
      </div>
    </form>
  );
}
