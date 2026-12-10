/** Role-aware navigation and permissions, mirroring the backend's checks (the API enforces them). */

export type AppRole = "platform_admin" | "hospital_admin" | "auditor";

export interface AppNavItem {
  label: string;
  href: string;
}

const ALL: (AppNavItem & { roles: readonly AppRole[] })[] = [
  { label: "Overview", href: "/app", roles: ["platform_admin", "hospital_admin", "auditor"] },
  { label: "Models", href: "/app/models", roles: ["platform_admin", "hospital_admin", "auditor"] },
  { label: "Jobs", href: "/app/jobs", roles: ["platform_admin", "hospital_admin", "auditor"] },
  { label: "Deletions", href: "/app/deletions", roles: ["platform_admin", "hospital_admin", "auditor"] },
  { label: "Audit", href: "/app/audit", roles: ["platform_admin", "hospital_admin", "auditor"] },
  { label: "Admin", href: "/app/admin", roles: ["platform_admin"] },
];

export function isRole(value: string): value is AppRole {
  return value === "platform_admin" || value === "hospital_admin" || value === "auditor";
}

/** The app sections a role may open. Unknown roles see only the overview. */
export function navFor(role: string): AppNavItem[] {
  return ALL.filter((item) => isRole(role) && item.roles.includes(role)).map(({ label, href }) => ({ label, href }));
}

/** Can this role open the given app path? */
export function canOpen(role: string, pathname: string): boolean {
  const items = navFor(role);
  const match = ALL.filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return match === undefined ? items.length > 0 : items.some((item) => item.href === match.href);
}

export const ROLE_LABEL: Record<AppRole, string> = {
  platform_admin: "Platform admin",
  hospital_admin: "Hospital admin",
  auditor: "Auditor",
};

export const roleLabel = (role: string): string => (isRole(role) ? ROLE_LABEL[role] : role);

/** Only platform admins start federated training (the API enforces it too). */
export const canStartTraining = (role: string): boolean => role === "platform_admin";

/** Who may act on deletion requests (the backend also enforces the four-eyes rule). */
export const canRequestDeletion = (role: string): boolean => role === "hospital_admin";
export const canDecideDeletion = (role: string): boolean => role === "platform_admin";
export const canVerifyAudit = (role: string): boolean => role === "platform_admin" || role === "auditor";
