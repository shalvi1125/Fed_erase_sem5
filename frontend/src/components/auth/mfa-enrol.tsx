"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Check, Copy } from "@/components/ui/icons";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { api, call, type Schemas } from "@/lib/api/client";
import { clearPendingMfa, type PendingMfa } from "@/lib/auth/pending";
import { startSession } from "@/lib/auth/session";

import { CodeForm } from "./code-form";

/**
 * `POST /auth/mfa/setup` issues a new secret on every call, so make it once per MFA
 * token (React's dev double-effects and re-renders must not rotate the secret).
 */
const setups = new Map<string, Promise<Schemas["MfaSetupResponse"] & { qr: string }>>();

function setupOnce(mfaToken: string) {
  let promise = setups.get(mfaToken);
  if (!promise) {
    promise = (async () => {
      const setup = await call((headers) => api.POST("/auth/mfa/setup", { body: { mfa_token: mfaToken }, headers }), {
        refreshOn401: false,
      });
      const qr = await QRCode.toDataURL(setup.otpauth_uri, {
        margin: 1,
        width: 232,
        errorCorrectionLevel: "M",
        color: { dark: "#000312", light: "#f4f7ff" },
      });
      return { ...setup, qr };
    })();
    promise.catch(() => setups.delete(mfaToken));
    setups.set(mfaToken, promise);
  }
  return promise;
}

/** Group the base32 key in fours so it can be typed by hand. */
const groupKey = (secret: string) => secret.replace(/(.{4})/g, "$1 ").trim();

export function MfaEnrol({ pending }: { pending: PendingMfa }) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const setup = useQuery({
    queryKey: ["mfa-setup", pending.mfaToken],
    queryFn: () => setupOnce(pending.mfaToken),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });

  if (setup.isPending) return <LoadingState rows={4} label="Preparing your authenticator key" />;
  if (setup.isError) {
    return <ErrorState error={setup.error} title="Couldn't start authenticator setup" onRetry={() => void setup.refetch()} />;
  }
  const { secret, qr } = setup.data;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="grid gap-8 md:grid-cols-[auto_1fr] md:items-start">
      <div className="flex flex-col items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- a generated data: URL, not a remote image */}
        <img src={qr} width={232} height={232} alt="QR code for adding FedErase to your authenticator app" className="rounded-2xl shadow-glow-soft" />
        <p className="text-[12px] text-text-dim">Scan with any TOTP authenticator app.</p>
      </div>
      <div className="space-y-5">
        <ol className="space-y-2 text-[14px] text-text-muted">
          <li>
            <span className="accent mr-2 text-glow-300">1</span>Scan the QR code, or enter the setup key by hand.
          </li>
          <li>
            <span className="accent mr-2 text-glow-300">2</span>Enter the 6-digit code the app shows to finish.
          </li>
        </ol>
        <div>
          <p className="mb-1.5 text-[13px] text-text-muted">Setup key</p>
          <div className="flex items-center gap-2 rounded-2xl border border-line bg-ink-900/60 px-4 py-3">
            <code className="flex-1 font-mono text-[14px] tracking-wider break-all text-text">{groupKey(secret)}</code>
            <Button variant="ghost" size="sm" onClick={() => void copy()} aria-label="Copy setup key">
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>
        <div className="rounded-2xl border border-warning/30 bg-warning/5 px-4 py-3 text-[12.5px] leading-relaxed text-text-muted">
          <p className="font-medium text-warning">Recovery</p>
          <p className="mt-1">
            FedErase doesn&rsquo;t issue recovery codes yet. Save this setup key somewhere safe, such as your password
            manager: it is the only way to add FedErase to a new authenticator app. It won&rsquo;t be shown again.
          </p>
        </div>
        <CodeForm
          submitLabel="Turn on two-step sign-in"
          failureMessages={{ 401: "That code didn't match. Check the time on your device and try the current code." }}
          onCode={async (code) => {
            const session = await call(
              (headers) => api.POST("/auth/mfa/confirm", { body: { mfa_token: pending.mfaToken, code }, headers }),
              { refreshOn401: false },
            );
            clearPendingMfa();
            setups.delete(pending.mfaToken);
            startSession(session);
            router.replace(pending.next);
          }}
        />
      </div>
    </div>
  );
}
