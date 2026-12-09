"use client";

import { useRouter } from "next/navigation";

import { AuthFrame } from "@/components/auth/auth-frame";
import { CodeForm } from "@/components/auth/code-form";
import { PendingGuard } from "@/components/auth/pending-guard";
import { api, call } from "@/lib/api/client";
import { clearPendingMfa } from "@/lib/auth/pending";
import { startSession } from "@/lib/auth/session";

export default function MfaVerifyPage() {
  const router = useRouter();
  return (
    <AuthFrame
      eyebrow="Two-step sign-in"
      before="Enter your"
      accent="code"
      after="."
      description="Open your authenticator app and enter the current 6-digit code for FedErase."
    >
      <PendingGuard kind="verify">
        {(pending) => (
          <>
            <p className="mb-4 text-center text-[13px] text-text-muted">
              Signing in as <span className="text-text">{pending.email}</span>
            </p>
            <CodeForm
              submitLabel="Verify and continue"
              failureMessages={{ 401: "That code didn't work. Codes change every 30 seconds; try the current one." }}
              onCode={async (code) => {
                const session = await call(
                  (headers) => api.POST("/auth/mfa/verify", { body: { mfa_token: pending.mfaToken, code }, headers }),
                  { refreshOn401: false },
                );
                clearPendingMfa();
                startSession(session);
                router.replace(pending.next);
              }}
            />
          </>
        )}
      </PendingGuard>
    </AuthFrame>
  );
}
