"use client";

import { PageHeader } from "@/components/app/ui";
import { AuditorDashboard, HospitalDashboard, PlatformDashboard } from "@/components/dashboards/dashboards";
import { useSession } from "@/lib/hooks";
import { roleLabel } from "@/lib/roles";

const INTRO: Record<string, { before: string; accent: string; description: string }> = {
  platform_admin: {
    before: "Run the",
    accent: "federation",
    description: "Train, approve, unlearn and compare. Everything here is live platform data.",
  },
  hospital_admin: {
    before: "Your hospital's",
    accent: "footprint",
    description: "What your hospital contributed, and your requests to remove it.",
  },
  auditor: {
    before: "Check the",
    accent: "record",
    description: "The tamper-evident record of who did what, verified on the server.",
  },
};

export default function OverviewPage() {
  const session = useSession();
  const user = session.status === "authenticated" ? session.user : null;
  const intro = (user && INTRO[user.role]) ?? { before: "The federation at a", accent: "glance", description: "" };
  return (
    <>
      <PageHeader eyebrow={user ? roleLabel(user.role) : "Overview"} before={intro.before} accent={intro.accent} after="." description={intro.description} />
      {user?.role === "platform_admin" ? <PlatformDashboard /> : null}
      {user?.role === "hospital_admin" ? <HospitalDashboard user={user} /> : null}
      {user?.role === "auditor" ? <AuditorDashboard /> : null}
    </>
  );
}
