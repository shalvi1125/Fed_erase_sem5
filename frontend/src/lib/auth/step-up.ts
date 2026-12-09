/**
 * Step-up tokens (password + fresh TOTP, valid 5 minutes) for sensitive actions.
 * The modal registers itself as the requester; the API layer asks for a token when
 * an action needs one or when the backend answers 403 + X-Step-Up-Required.
 */
import { ApiError } from "@/lib/api/errors";

type Requester = () => Promise<string>;

let requester: Requester | null = null;
let cached: { token: string; expiresAt: number } | null = null;

export function registerStepUpRequester(fn: Requester): () => void {
  requester = fn;
  return () => {
    if (requester === fn) requester = null;
  };
}

export function rememberStepUp(token: string, expiresInSeconds: number, now = Date.now()): void {
  cached = { token, expiresAt: now + expiresInSeconds * 1000 };
}

export function clearStepUp(): void {
  cached = null;
}

/** A valid step-up token: cached if it has >15 s left, else ask the user. */
export async function obtainStepUp(options: { force?: boolean } = {}, now = Date.now()): Promise<string> {
  if (!options.force && cached && cached.expiresAt - 15_000 > now) return cached.token;
  cached = null;
  if (!requester) throw new ApiError(403, "This action needs an identity check.");
  return requester();
}
