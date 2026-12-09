"use client";

import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/icons";
import { Spinner } from "@/components/ui/states";
import { mightHaveSession, refreshSession, type User } from "@/lib/auth/session";
import { useSession } from "@/lib/hooks";

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="glow-field flex min-h-svh flex-col items-center justify-center gap-4 px-6 text-center">{children}</div>
  );
}

/**
 * Route protection for /app: restore the session from the refresh cookie (the
 * access token lives in memory only), else send the user to sign in.
 */
export function RequireAuth({ children }: { children: (user: User) => ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (session.status === "unknown") {
      if (!mightHaveSession()) {
        router.replace(`/login?next=${encodeURIComponent(pathname)}`);
        return;
      }
      let active = true;
      void refreshSession().then((outcome) => {
        if (active) setUnavailable(outcome === "unavailable");
      });
      return () => {
        active = false;
      };
    }
    if (session.status === "anonymous" && session.reason !== "expired") {
      // Signed out, or a refresh the server rejected: start a fresh sign-in.
      router.replace(session.reason === "signed-out" ? "/login" : `/login?next=${encodeURIComponent(pathname)}`);
    }
    // "expired" is handled by SessionExpiryRedirect (-> /session-expired).
    return undefined;
  }, [session, router, pathname, attempt]);

  if (session.status === "authenticated") return <>{children(session.user)}</>;
  if (unavailable) {
    return (
      <Centered>
        <Alert size={22} className="text-danger" />
        <p className="text-[17px]">Can&rsquo;t reach the FedErase API</p>
        <p className="max-w-md text-[14px] text-text-muted">Your session may still be valid. Check that the API is running, then try again.</p>
        <Button
          variant="ghost"
          onClick={() => {
            setUnavailable(false);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </Centered>
    );
  }
  return (
    <Centered>
      <Spinner label="Restoring your session" />
      <p className="text-[13px] text-text-muted">Restoring your session…</p>
    </Centered>
  );
}
