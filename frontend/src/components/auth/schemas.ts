import { z } from "zod";

/** A 6-digit TOTP code (spaces allowed while typing, stripped before sending). */
export const codeField = z
  .string()
  .transform((value) => value.replace(/\s+/g, ""))
  .pipe(z.string().regex(/^\d{6}$/, "Enter the 6-digit code."));

export const loginSchema = z.object({
  email: z.string().trim().min(3, "Enter your email address.").max(320),
  password: z.string().min(1, "Enter your password.").max(128),
});
export type LoginValues = z.infer<typeof loginSchema>;

export const codeSchema = z.object({ code: codeField });
export type CodeValues = z.input<typeof codeSchema>;

/**
 * Mirrors the backend password policy (`core/security.py`): 12-128 characters, at
 * least 5 distinct characters, and not containing the email's local part.
 */
export function passwordProblems(password: string, email: string | null): string | null {
  if (password.length < 12) return "Use at least 12 characters.";
  if (password.length > 128) return "Use at most 128 characters.";
  if (new Set(password).size < 5) return "Use at least 5 different characters.";
  const local = email?.split("@")[0]?.toLowerCase() ?? "";
  if (local.length >= 3 && password.toLowerCase().includes(local)) return "Don't include your email name in the password.";
  return null;
}

export function acceptInviteSchema(email: string | null) {
  return z
    .object({ password: z.string(), confirm: z.string() })
    .superRefine((values, ctx) => {
      const problem = passwordProblems(values.password, email);
      if (problem) ctx.addIssue({ code: "custom", path: ["password"], message: problem });
      if (values.confirm !== values.password) ctx.addIssue({ code: "custom", path: ["confirm"], message: "Passwords don't match." });
    });
}
export type AcceptInviteValues = { password: string; confirm: string };
