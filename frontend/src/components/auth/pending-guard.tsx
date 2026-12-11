"use client";

import { useSyncExternalStore } from "react";

import { ButtonLink } from "@/components/ui/button";
import { EmptyState, LoadingState } from "@/components/ui/states";
import { getPendingMfa, type PendingMfa } from "@/lib/auth/pending";

const noSubscription = () => () => undefined;

/**
 * Render children only with a live MFA step for this page's kind. The step survives
 * a reload of this tab for its few minutes; after that, or in a new tab, it asks
 * the user to sign in again.
 */
export function PendingGuard({ kind, children }: { kind: PendingMfa["kind"]; children: (pending: PendingMfa) => React.ReactNode }) {
  const stored = useSyncExternalStore<PendingMfa | null | undefined>(noSubscription, getPendingMfa, () => undefined);
  const pending = stored === undefined ? undefined : stored && stored.kind === kind ? stored : null;

  if (pending === undefined) return <LoadingState rows={2} />;
  if (pending === null) {
    return (
      <EmptyState title="Sign in again to get a new code step">
        <p>The code step lasts a few minutes and stays in the tab where you signed in.</p>
        <ButtonLink href="/login" size="sm" className="mt-4">
          Sign in again
        </ButtonLink>
      </EmptyState>
    );
  }
  return <>{children(pending)}</>;
}
