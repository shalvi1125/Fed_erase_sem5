"use client";

import Link from "next/link";
import { type ReactNode, useEffect, useState } from "react";

import { Logo } from "@/components/ui/logo";
import { scrollToTarget } from "@/lib/scroll";

export interface NavLink {
  label: string;
  /** "#id" scrolls within the page; anything else is a route. */
  href: string;
  active?: boolean;
}

/**
 * Top navigation: logo left, links centred, actions right (reference layout).
 * `solid` (app and auth screens) keeps dense content from reading through the bar
 * even where backdrop blur is unavailable; the landing page keeps the glass look.
 */
export function TopNav({
  links = [],
  right,
  logoHref = "/",
  solid = false,
}: {
  links?: NavLink[];
  right?: ReactNode;
  logoHref?: string;
  solid?: boolean;
}) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header
      data-chrome
      className={`fixed inset-x-0 top-0 z-50 transition-[background-color,backdrop-filter,border-color] duration-500 ${
        scrolled
          ? `border-b border-line/60 backdrop-blur-xl ${solid ? "bg-ink-900/90" : "bg-ink-900/45"}`
          : "border-b border-transparent"
      }`}
    >
      <div className="mx-auto grid h-16 max-w-[1440px] grid-cols-[1fr_auto_1fr] items-center px-5 md:px-10">
        <div className="justify-self-start">
          <Logo href={logoHref} />
        </div>
        <nav aria-label="Primary" className="hidden items-center gap-7 md:flex">
          {links.map((link) =>
            link.href.startsWith("#") ? (
              <button
                key={link.href}
                type="button"
                onClick={() => scrollToTarget(link.href)}
                className="text-[13px] text-text/85 transition-colors hover:text-text"
              >
                {link.label}
              </button>
            ) : (
              <Link
                key={link.href}
                href={link.href}
                aria-current={link.active ? "page" : undefined}
                className={`text-[13px] transition-colors hover:text-text ${link.active ? "text-text" : "text-text/70"}`}
              >
                {link.label}
                {link.active ? <span className="mx-auto mt-1 block h-px w-4 bg-glow-300 shadow-[0_0_8px_#6fb7ff]" /> : null}
              </Link>
            ),
          )}
        </nav>
        <div className="flex items-center gap-2 justify-self-end">{right}</div>
      </div>
    </header>
  );
}
