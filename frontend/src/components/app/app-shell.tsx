"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useState } from "react";

import { PageChrome } from "@/components/chrome/chrome";
import { TopNav } from "@/components/chrome/top-nav";
import { HealthBadge } from "@/components/health-badge";
import { Button } from "@/components/ui/button";
import { LogOut, Shield } from "@/components/ui/icons";
import { EmptyState } from "@/components/ui/states";
import { logout, type User } from "@/lib/auth/session";
import { canOpen, navFor, roleLabel } from "@/lib/roles";

/** Honest-labelling banner shown on every app page. */
export function SimulationBanner() {
  return (
    <div role="note" className="border-b border-glow-300/20 bg-[linear-gradient(90deg,rgb(31_63_255/0.16),rgb(111_183_255/0.1),rgb(31_63_255/0.16))]">
      <p className="mx-auto flex max-w-[1440px] items-center justify-center gap-2 px-5 py-1.5 text-center text-[12.5px] text-text/90">
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-glow-300 shadow-[0_0_8px_#6fb7ff]" />
        Simulated federation on public de-identified data (MedMNIST)
      </p>
    </div>
  );
}

function UserMenu({ user }: { user: User }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <span className="hidden flex-col items-end leading-tight lg:flex">
        <span className="max-w-[22ch] truncate text-[12.5px] text-text">{user.email}</span>
        <span className="text-[11px] text-text-dim">{roleLabel(user.role)}</span>
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await logout();
        }}
      >
        <LogOut size={14} /> Sign out
      </Button>
    </div>
  );
}

/** Mobile nav: the same role-aware links as a scrollable pill row. */
function MobileNav({ items, pathname }: { items: { label: string; href: string }[]; pathname: string }) {
  return (
    <nav aria-label="App sections" className="flex gap-2 overflow-x-auto px-5 py-2 md:hidden">
      {items.map((item) => {
        const active = item.href === "/app" ? pathname === "/app" : pathname.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`shrink-0 rounded-full border px-3 py-1 text-[12.5px] ${active ? "border-glow-300/60 bg-blue-700/25 text-text" : "border-line text-text-muted"}`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** The signed-in app frame: role-aware nav, the simulation banner, page chrome. */
export function AppShell({ user, children }: { user: User; children: ReactNode }) {
  const pathname = usePathname();
  const items = navFor(user.role);
  const links = items.map((item) => ({
    ...item,
    active: item.href === "/app" ? pathname === "/app" : pathname.startsWith(item.href),
  }));
  const allowed = canOpen(user.role, pathname);

  return (
    <>
      <div aria-hidden className="glow-field fixed inset-0 -z-10" />
      <TopNav solid links={links} logoHref="/app" right={<UserMenu user={user} />} />
      <div className="fixed inset-x-0 top-16 z-40 bg-ink-900/70 backdrop-blur-xl">
        <SimulationBanner />
        <MobileNav items={items} pathname={pathname} />
      </div>
      <main id="main" className="mx-auto min-h-svh max-w-[1180px] px-5 pt-32 pb-20 md:px-10 md:pt-28">
        {allowed ? (
          children
        ) : (
          <EmptyState title="This section isn't available for your role">
            <p>Your role ({roleLabel(user.role)}) can&rsquo;t open this page. The API enforces the same rule.</p>
          </EmptyState>
        )}
      </main>
      <footer className="mx-auto flex max-w-[1180px] flex-col items-start gap-3 border-t border-line px-5 py-6 text-[12px] text-text-dim md:flex-row md:items-center md:justify-between md:px-10">
        <span className="inline-flex items-center gap-2">
          <Shield size={13} /> Unlearning is approximate: results are measured against a retrained reference, not proven.
        </span>
        <HealthBadge compact />
      </footer>
      <PageChrome />
    </>
  );
}
