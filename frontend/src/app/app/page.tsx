"use client";

import { PageHeader } from "@/components/app/ui";
import { AuditorDashboard, HospitalDashboard, PlatformDashboard } from "@/components/dashboards/dashboards";
import { useSession } from "@/lib/hooks";
import { roleLabel } from "@/lib/roles";

const INTRO: Record<string, { before: string; accent: string; description: string }> = {
  platform_admin: {
    before: "Run the",
    accent: "federation",
    description: "Hospitals, invitations, access requests, approvals and jobs, plus how each unlearning compared with retraining. All read from the platform database.",
  },
  hospital_admin: {
    before: "Your hospital's",
    accent: "footprint",
    description: "Your model versions, what your hospital contributed to training, your deletion requests and your audit trail.",
  },
  auditor: {
    before: "Check the",
    accent: "record",
    description: "A read-only view of the hash-chained audit log, with server-side verification of the whole chain.",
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
