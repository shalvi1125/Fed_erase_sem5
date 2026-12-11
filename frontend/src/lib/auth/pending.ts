/**
 * The short-lived MFA token between "password accepted" and "code verified".
 * Kept in memory and mirrored to this tab's sessionStorage, so a reload of the code
 * page keeps the step (closing the tab ends it). The token lives 5 minutes and is
 * useless without the authenticator code; access and refresh tokens never touch
 * storage.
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
const STORAGE_KEY = "federase.pending-mfa";
let pending: PendingMfa | null = null;
let hydrated = false;

function isPending(value: unknown): value is PendingMfa {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.mfaToken === "string" &&
    typeof v.email === "string" &&
    (v.kind === "verify" || v.kind === "enrol") &&
    typeof v.next === "string" &&
    typeof v.issuedAt === "number"
  );
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null; // storage blocked: memory only
  }
}

/** Read the tab's stored step once (client only), so repeated reads return one object. */
function hydrate(): void {
  if (hydrated) return;
  const store = storage();
  if (!store) return;
  hydrated = true;
  try {
    const raw = store.getItem(STORAGE_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (isPending(value)) pending = value;
    else if (raw) store.removeItem(STORAGE_KEY);
  } catch {
    store.removeItem(STORAGE_KEY);
  }
}

function persist(): void {
  const store = storage();
  if (!store) return;
  try {
    if (pending) store.setItem(STORAGE_KEY, JSON.stringify(pending));
    else store.removeItem(STORAGE_KEY);
  } catch {
    // quota or blocked storage: the step still works until a reload
  }
}

export function setPendingMfa(value: Omit<PendingMfa, "issuedAt">): void {
  hydrated = true;
  pending = { ...value, issuedAt: Date.now() };
  persist();
}

export function getPendingMfa(now = Date.now()): PendingMfa | null {
  hydrate();
  if (pending && now - pending.issuedAt > LIFETIME_MS) {
    pending = null;
    persist();
  }
  return pending;
}

export function clearPendingMfa(): void {
  hydrated = true;
  pending = null;
  persist();
}

/** Tests only: forget the in-memory copy, as a page reload would. */
export function __forgetPendingInMemoryForTests(): void {
  pending = null;
  hydrated = false;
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
