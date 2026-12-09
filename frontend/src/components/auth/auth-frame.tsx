import type { ReactNode } from "react";

import { PageChrome } from "@/components/chrome/chrome";
import { TopNav } from "@/components/chrome/top-nav";
import { ButtonLink } from "@/components/ui/button";
import { Eyebrow, GlassCard, Headline } from "@/components/ui/glass";

/** Shared frame for sign-in, MFA, invitation and status pages (same chrome as the landing). */
export function AuthFrame({
  eyebrow,
  before,
  accent,
  after = "",
  description,
  children,
  wide = false,
}: {
  eyebrow: string;
  before: string;
  accent: string;
  after?: string;
  description?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <>
      <div aria-hidden className="glow-field fixed inset-0 -z-10" />
      {/* A soft horizon streak, echoing the landing footer. */}
      <div
        aria-hidden
        className="pointer-events-none fixed inset-x-0 bottom-[-30vh] -z-10 h-[60vh] bg-[radial-gradient(50%_50%_at_50%_50%,rgb(47_158_255/0.22),transparent_70%)]"
      />
      <TopNav
        solid
        right={
          <ButtonLink href="/" variant="ghost" size="sm">
            Back to site
          </ButtonLink>
        }
      />
      <main id="main" className="relative flex min-h-svh items-center justify-center px-5 pt-24 pb-16">
        <div className={`w-full ${wide ? "max-w-[760px]" : "max-w-[460px]"}`}>
          <div className="mb-6 text-center">
            <Eyebrow>{eyebrow}</Eyebrow>
            <Headline as="h1" before={before} accent={accent} after={after} className="mt-4 text-[clamp(32px,4vw,46px)]" />
            {description ? <div className="mx-auto mt-3 max-w-[44ch] text-[14px] leading-relaxed text-text-muted">{description}</div> : null}
          </div>
          <GlassCard className="p-6 md:p-8">{children}</GlassCard>
        </div>
      </main>
      <PageChrome />
    </>
  );
}
