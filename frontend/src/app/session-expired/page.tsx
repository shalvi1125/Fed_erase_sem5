"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { AuthFrame } from "@/components/auth/auth-frame";
import { ButtonLink } from "@/components/ui/button";
import { safeNext } from "@/lib/auth/pending";

function SignInAgain() {
  const next = safeNext(useSearchParams().get("next"));
  return (
    <div className="flex flex-col items-center gap-4 text-center">
      <p className="text-[14px] text-text-muted">
        A session ends when its refresh period runs out, when you sign out in another tab, or when the server sees a
        refresh token used twice (a sign it may have been copied). Sign in again to continue.
      </p>
      <ButtonLink href={`/login?next=${encodeURIComponent(next)}`} size="lg">
        Sign in again
      </ButtonLink>
    </div>
  );
}

export default function SessionExpiredPage() {
  return (
    <AuthFrame eyebrow="Signed out" before="Your session has" accent="ended" after=".">
      <Suspense fallback={null}>
        <SignInAgain />
      </Suspense>
    </AuthFrame>
  );
}
