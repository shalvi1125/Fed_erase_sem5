/** Where an access request stands, read from the invitations sent to the same email. */

export interface InvitationLike {
  email: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
}

export type AccessStatus = "new" | "invited" | "accepted" | "expired";

export const sameEmail = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * "accepted" once any invitation to that email was used, else "invited" while one is
 * still open, "expired" when every one lapsed, and "new" when none was sent.
 * `invitation` is the one the status refers to (the newest of its kind).
 */
export function accessStatus<T extends InvitationLike>(email: string, invitations: readonly T[], now: number): { status: AccessStatus; invitation: T | null } {
  const mine = invitations.filter((i) => sameEmail(i.email, email)).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const used = mine.find((i) => i.used_at !== null);
  if (used) return { status: "accepted", invitation: used };
  const open = mine.find((i) => Date.parse(i.expires_at) > now);
  if (open) return { status: "invited", invitation: open };
  return mine[0] ? { status: "expired", invitation: mine[0] } : { status: "new", invitation: null };
}
