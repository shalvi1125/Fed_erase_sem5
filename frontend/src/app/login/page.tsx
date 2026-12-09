import type { Metadata } from "next";
import { Suspense } from "react";

import { AuthFrame } from "@/components/auth/auth-frame";
import { LoginForm } from "@/components/auth/login-form";
import { LoadingState } from "@/components/ui/states";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <AuthFrame
      eyebrow="Sign in"
      before="Welcome"
      accent="back"
      after="."
      description="Accounts are created by invitation. Admin roles confirm each sign-in with an authenticator code."
    >
      <Suspense fallback={<LoadingState rows={3} />}>
        <LoginForm />
      </Suspense>
    </AuthFrame>
  );
}
