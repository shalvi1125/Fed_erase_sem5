import type { ReactNode } from "react";

import { describeError } from "@/lib/api/errors";

import { Button } from "./button";
import { Alert, Cube, Refresh } from "./icons";

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-text-muted">
      <span
        aria-hidden
        className="h-4 w-4 animate-spin rounded-full border-2 border-glow-300/25 border-t-glow-300"
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Shimmering placeholder rows while data loads. */
export function LoadingState({ rows = 3, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden
          className="h-11 animate-pulse rounded-xl bg-[linear-gradient(90deg,rgb(255_255_255/0.03),rgb(111_183_255/0.08),rgb(255_255_255/0.03))]"
          style={{ animationDelay: `${i * 120}ms` }}
        />
      ))}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line px-6 py-10 text-center">
      <Cube size={22} className="text-glow-300/70" />
      <p className="text-[15px] text-text">{title}</p>
      {children ? <div className="max-w-md text-[13px] text-text-muted">{children}</div> : null}
    </div>
  );
}

export function ErrorState({ error, onRetry, title = "Couldn't load this" }: { error: unknown; onRetry?: () => void; title?: string }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl border border-danger/30 bg-danger/5 px-6 py-8 text-center">
      <Alert size={20} className="text-danger" />
      <p className="text-[15px] text-text">{title}</p>
      <p className="max-w-md text-[13px] text-text-muted">{describeError(error)}</p>
      {onRetry ? (
        <Button variant="ghost" size="sm" onClick={onRetry}>
          <Refresh size={14} /> Try again
        </Button>
      ) : null}
    </div>
  );
}
