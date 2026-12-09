"use client";

import { useSyncExternalStore } from "react";

import { ButtonLink } from "@/components/ui/button";
import { EmptyState, LoadingState } from "@/components/ui/states";
import { getPendingMfa, type PendingMfa } from "@/lib/auth/pending";

const noSubscription = () => () => undefined;

/**
 * Render children only with a live MFA step for this page's kind. The MFA token is
 * held in memory, so a reload or a stale tab lands on the "start again" state.
 */
export function PendingGuard({ kind, children }: { kind: PendingMfa["kind"]; children: (pending: PendingMfa) => React.ReactNode }) {
  const stored = useSyncExternalStore<PendingMfa | null | undefined>(noSubscription, getPendingMfa, () => undefined);
  const pending = stored === undefined ? undefined : stored && stored.kind === kind ? stored : null;

  if (pending === undefined) return <LoadingState rows={2} />;
  if (pending === null) {
    return (
      <EmptyState title="This sign-in step has expired">
        <p>For your security, the code step only lasts a few minutes and doesn&rsquo;t survive a page reload.</p>
        <ButtonLink href="/login" size="sm" className="mt-4">
          Start again
        </ButtonLink>
      </EmptyState>
    );
  }
  return <>{children(pending)}</>;
}
