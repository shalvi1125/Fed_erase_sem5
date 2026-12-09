import type { Metadata } from "next";

import { AcceptInvite } from "@/components/auth/accept-invite";
import { AuthFrame } from "@/components/auth/auth-frame";

export const metadata: Metadata = { title: "Accept invitation" };

export default function InvitePage() {
  return (
    <AuthFrame
      eyebrow="Invitation"
      before="Choose a"
      accent="password"
      after="."
      description="Finish creating your FedErase account. Admin roles set up an authenticator app at first sign-in."
    >
      <AcceptInvite />
    </AuthFrame>
  );
}
