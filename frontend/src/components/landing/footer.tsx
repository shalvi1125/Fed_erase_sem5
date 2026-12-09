"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { HealthBadge } from "@/components/health-badge";
import { GitHub } from "@/components/ui/icons";
import { LogoMark } from "@/components/ui/logo";
import { GITHUB_URL } from "@/lib/env";
import { scrollToTarget } from "@/lib/scroll";

function Column({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="accent text-[20px] text-glow-100">{title}</h3>
      <ul className="mt-3 space-y-2 text-[14px] text-text-muted">{children}</ul>
    </div>
  );
}

function Jump({ href, children }: { href: string; children: ReactNode }) {
  return (
    <li>
      <a
        href={href}
        onClick={(event) => {
          event.preventDefault();
          scrollToTarget(href);
        }}
        className="transition-colors hover:text-text"
      >
        {children}
      </a>
    </li>
  );
}

/** Landing footer: real links only, plus the live API status from `GET /health`. */
export function Footer() {
  return (
    <footer className="relative z-10 overflow-hidden bg-ink-950 px-6 pt-24 pb-10 md:px-16">
      {/* Horizon streak (reference): a thin bright line with a soft glow above it. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-[radial-gradient(60%_100%_at_50%_0%,rgb(47_158_255/0.28),transparent_70%)]" />
      <div aria-hidden className="pointer-events-none absolute top-0 left-1/2 h-px w-[80vw] -translate-x-1/2 bg-[linear-gradient(90deg,transparent,#bfefff,transparent)] shadow-[0_0_18px_2px_rgb(111_183_255/0.6)]" />

      <div className="relative mx-auto max-w-[1280px]">
        <div className="flex flex-col gap-12 md:flex-row md:items-start md:justify-between">
          <div>
            <div className="flex items-center gap-4">
              <LogoMark size={56} />
              <p className="text-[clamp(44px,6vw,88px)] leading-none tracking-[-0.04em]">
                Fed<span className="accent text-glow-100">Erase</span>
              </p>
            </div>
            <p className="mt-5 max-w-[42ch] text-[14px] leading-relaxed text-text-muted">
              Resource-adaptive federated unlearning: train together, record each contribution, and remove one on
              request, with measured results and an audit trail.
            </p>
            <div className="mt-6">
              <HealthBadge />
            </div>
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-10 sm:grid-cols-3">
            <Column title="Explore">
              <Jump href="#features">What it does</Jump>
              <Jump href="#how">How it works</Jump>
              <Jump href="#honesty">What we claim</Jump>
            </Column>
            <Column title="Access">
              <Jump href="#request-access">Request access</Jump>
              <li>
                <Link href="/login" className="transition-colors hover:text-text">
                  Sign in
                </Link>
              </li>
            </Column>
            {GITHUB_URL ? (
              <Column title="Source">
                <li>
                  <a href={GITHUB_URL} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-2 transition-colors hover:text-text">
                    <GitHub size={15} /> GitHub
                  </a>
                </li>
              </Column>
            ) : null}
          </nav>
        </div>
        <div className="mt-16 flex flex-col gap-3 border-t border-line pt-6 text-[12px] text-text-dim md:flex-row md:items-center md:justify-between">
          <p>FedErase is a research prototype. Unlearning is approximate; results are measured, not proven.</p>
          <p>Simulated hospitals on MedMNIST, a public, de-identified dataset. No real patient data.</p>
        </div>
      </div>
    </footer>
  );
}
