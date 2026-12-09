"use client";

import { useEffect } from "react";

import { ButtonLink } from "@/components/ui/button";
import { ArrowRight } from "@/components/ui/icons";
import { mightHaveSession, refreshSession } from "@/lib/auth/session";
import { useSession } from "@/lib/hooks";
import { scrollToTarget } from "@/lib/scroll";

/**
 * Right side of the public nav: "Log in" + "Request access" (there is no public
 * sign-up), or "Open dashboard" when a session can be restored from the cookie.
 */
export function NavAuthActions({ accessHref = "#request-access" }: { accessHref?: string }) {
  const session = useSession();
  useEffect(() => {
    if (session.status === "unknown" && mightHaveSession()) void refreshSession();
  }, [session.status]);

  if (session.status === "authenticated") {
    return (
      <ButtonLink href="/app" size="sm">
        Open dashboard <ArrowRight size={14} />
      </ButtonLink>
    );
  }
  return (
    <>
      <ButtonLink href="/login" variant="ghost" size="sm">
        Log in
      </ButtonLink>
      <ButtonLink
        href={accessHref}
        size="sm"
        className="hidden sm:inline-flex"
        onClick={(event) => {
          if (!accessHref.startsWith("#")) return;
          event.preventDefault();
          scrollToTarget(accessHref);
        }}
      >
        Request access
      </ButtonLink>
    </>
  );
}
