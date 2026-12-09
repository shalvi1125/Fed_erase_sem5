/**
 * Public runtime configuration. Only NEXT_PUBLIC_* values reach the browser, and
 * they are inlined at build time, so each must be referenced literally.
 */

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** Only absolute http(s) URLs are accepted; anything else is treated as unset. */
export function safeExternalUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Base URL of the FedErase API (must share the browser's host with this app for cookies). */
export const API_BASE_URL = trimSlash(
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8000",
);

/** The project's real source repository, if configured. Never invented. */
export const GITHUB_URL = safeExternalUrl(process.env.NEXT_PUBLIC_GITHUB_URL);
