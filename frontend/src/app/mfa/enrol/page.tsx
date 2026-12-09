"use client";

import { AuthFrame } from "@/components/auth/auth-frame";
import { MfaEnrol } from "@/components/auth/mfa-enrol";
import { PendingGuard } from "@/components/auth/pending-guard";

export default function MfaEnrolPage() {
  return (
    <AuthFrame
      wide
      eyebrow="Set up two-step sign-in"
      before="Add your"
      accent="authenticator"
      after="."
      description="Your role needs a time-based code at every sign-in and before sensitive actions."
    >
      <PendingGuard kind="enrol">{(pending) => <MfaEnrol pending={pending} />}</PendingGuard>
    </AuthFrame>
  );
}
