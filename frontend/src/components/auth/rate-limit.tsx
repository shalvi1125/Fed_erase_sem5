"use client";

import { useEffect, useState } from "react";

import { ApiError, describeError } from "@/lib/api/errors";

import { Alert } from "@/components/ui/icons";

/** Seconds left until `until` (ms timestamp), ticking once a second. */
export function useCountdown(until: number | null): number {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (until === null) return;
    const tick = () => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [until]);
  return until === null ? 0 : left;
}

/** A retry deadline from a 429's Retry-After (default 60 s). */
export const retryDeadline = (retryAfter: number | null): number => Date.now() + (retryAfter ?? 60) * 1000;

export type FormFailure = { message: string; until: number | null } | null;

/** Turn an error into a form message; rate limits carry a retry deadline. */
export function failureFrom(error: unknown, messages: Partial<Record<number, string>> = {}): FormFailure {
  if (error instanceof ApiError) {
    if (error.isRateLimited) {
      return { message: "Too many attempts.", until: retryDeadline(error.retryAfter) };
    }
    const custom = messages[error.status];
    if (custom) return { message: custom, until: null };
  }
  return { message: describeError(error), until: null };
}

/** Inline error line for auth forms, with a live countdown when rate-limited. */
export function FormError({ failure }: { failure: FormFailure }) {
  const seconds = useCountdown(failure?.until ?? null);
  if (!failure) return <div aria-live="polite" className="min-h-5" />;
  const limited = failure.until !== null;
  if (limited && seconds === 0) return <div aria-live="polite" className="min-h-5" />;
  return (
    <div aria-live="polite" className="min-h-5">
      <p role="alert" className={`flex items-start gap-2 text-[13px] ${limited ? "text-warning" : "text-danger"}`}>
        <Alert size={14} className="mt-0.5 shrink-0" />
        <span>{limited ? `${failure.message} Try again in ${seconds}s.` : failure.message}</span>
      </p>
    </div>
  );
}

/** True while a rate-limit countdown is still running. */
export function useLimited(failure: FormFailure): boolean {
  return useCountdown(failure?.until ?? null) > 0;
}
