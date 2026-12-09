/**
 * The short-lived MFA token between "password accepted" and "code verified".
 * Memory only: a reload sends the user back to /login, which is the safe default.
 */
export interface PendingMfa {
  mfaToken: string;
  email: string;
  kind: "verify" | "enrol";
  next: string;
  issuedAt: number;
}

/** The backend's MFA token lives 5 minutes; give up slightly earlier. */
const LIFETIME_MS = 4.5 * 60_000;
let pending: PendingMfa | null = null;

export function setPendingMfa(value: Omit<PendingMfa, "issuedAt">): void {
  pending = { ...value, issuedAt: Date.now() };
}

export function getPendingMfa(now = Date.now()): PendingMfa | null {
  if (pending && now - pending.issuedAt > LIFETIME_MS) pending = null;
  return pending;
}

export function clearPendingMfa(): void {
  pending = null;
}

/** Only same-site relative paths are allowed as post-login destinations. */
export function safeNext(value: string | null | undefined, fallback = "/app"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return fallback;
  }
  return value;
}

/** Email of a just-accepted invitation, to prefill the sign-in form (memory only). */
let loginHint: string | null = null;

export function setLoginHint(email: string | null): void {
  loginHint = email;
}

export function takeLoginHint(): string | null {
  const value = loginHint;
  loginHint = null;
  return value;
}
