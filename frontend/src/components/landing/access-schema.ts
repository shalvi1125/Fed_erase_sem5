import { z } from "zod";

/** Client-side mirror of the backend's `AccessRequestIn` limits (the API re-validates). */
export const accessRequestSchema = z.object({
  name: z.string().trim().min(1, "Tell us your name.").max(200, "Use at most 200 characters."),
  email: z
    .string()
    .trim()
    .min(3, "Enter your email address.")
    .max(320, "Use at most 320 characters.")
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter a valid email address."),
  organization: z.string().trim().min(1, "Tell us where you work.").max(200, "Use at most 200 characters."),
  message: z
    .string()
    .trim()
    .min(1, "Tell us briefly what you'd like to evaluate.")
    .max(4000, "Use at most 4,000 characters."),
});

export type AccessRequestValues = z.infer<typeof accessRequestSchema>;

export const ACCESS_FIELDS = ["name", "email", "organization", "message"] as const;
