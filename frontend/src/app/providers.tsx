"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";

import { StepUpHost } from "@/components/auth/step-up-modal";
import { ApiError, StepUpCancelled } from "@/lib/api/errors";
import { useSession } from "@/lib/hooks";

/** Don't retry client errors (4xx) or a cancelled identity check; retry others twice. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof StepUpCancelled) return false;
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

/** When a session expires inside the app, send the user to /session-expired. */
function SessionExpiryRedirect() {
  const session = useSession();
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    if (session.status === "anonymous" && session.reason === "expired" && pathname.startsWith("/app")) {
      router.replace(`/session-expired?next=${encodeURIComponent(pathname)}`);
    }
  }, [session, pathname, router]);
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: shouldRetry, staleTime: 10_000, refetchOnWindowFocus: true },
          mutations: { retry: false },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      {children}
      <StepUpHost />
      <SessionExpiryRedirect />
    </QueryClientProvider>
  );
}
