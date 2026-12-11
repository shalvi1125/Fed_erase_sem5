import { createHmac } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32(secret: string): Buffer {
  let bits = "";
  for (const char of secret.replace(/=+$/, "").toUpperCase()) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) throw new Error("invalid base32 secret");
    bits += value.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** RFC 6238 code (SHA-1, 6 digits, 30 s) for one time window. */
export function totp(secret: string, window: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(window));
  const mac = createHmac("sha1", base32(secret)).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return value.toString().padStart(6, "0");
}

/** Shared by every clock in the worker, so specs run back to back never replay a code. */
const used = new Map<string, number>();

/**
 * Codes are single-use per account (the API rejects a replayed window), so every
 * new code for an account waits for a window later than the last one it used.
 */
export class CodeClock {
  private readonly used = used;

  async next(account: string, secret: string): Promise<string> {
    for (;;) {
      const now = Date.now() / 1000;
      const window = Math.floor(now / 30);
      const left = 30 - (now % 30);
      if (window > (this.used.get(account) ?? -1) && left > 3) {
        this.used.set(account, window);
        return totp(secret, window);
      }
      await new Promise((resolve) => setTimeout(resolve, (left + 0.5) * 1000));
    }
  }
}
