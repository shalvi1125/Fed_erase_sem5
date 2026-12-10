"use client";

import type { ReactNode } from "react";

import { ArrowDown, ArrowUp, GitHub, Mail } from "@/components/ui/icons";
import { GITHUB_URL } from "@/lib/env";
import { useScrollProgress } from "@/lib/hooks";
import { meterSegments, scrollToTarget } from "@/lib/scroll";

/** Left-edge bracketed scroll meter: [▮▮▮▮] 57% (vertical, as in the reference). */
export function ScrollMeter() {
  const { progress, scrollable } = useScrollProgress();
  // A page that fits the viewport is fully seen: show it as 100%.
  const shown = scrollable ? progress : 1;
  const percent = Math.round(shown * 100);
  const lit = meterSegments(shown);
  return (
    <div
      role="progressbar"
      aria-label="Page scrolled"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      data-chrome
      className="pointer-events-none fixed top-1/2 left-7 z-40 hidden -translate-y-1/2 flex-col items-center md:flex"
    >
      <span aria-hidden className="h-1.5 w-3.5 border-x border-t border-text/70" />
      <span aria-hidden className="my-1 flex flex-col-reverse gap-[3px]">
        {Array.from({ length: 10 }, (_, i) => (
          <span
            key={i}
            className={`h-[5px] w-[7px] transition-colors duration-300 ${i < lit ? "bg-text shadow-[0_0_6px_rgb(244_247_255/0.7)]" : "bg-text/15"}`}
          />
        ))}
      </span>
      <span aria-hidden className="h-1.5 w-3.5 border-x border-b border-text/70" />
      <span aria-hidden className="accent mt-2 text-[13px] text-text">
        {percent}%
      </span>
    </div>
  );
}

function RailButton({ label, children, href, onClick }: { label: string; children: ReactNode; href?: string; onClick?: () => void }) {
  const cls =
    "glass flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-[color,box-shadow,border-color] hover:border-glow-300/60 hover:text-text hover:shadow-glow-soft";
  return href ? (
    <a href={href} target="_blank" rel="noreferrer noopener" aria-label={label} title={label} className={cls}>
      {children}
    </a>
  ) : (
    <button type="button" onClick={onClick} aria-label={label} title={label} className={cls}>
      {children}
    </button>
  );
}

/** Right-edge rail. Only real destinations: GitHub when configured, in-page jumps. */
export function LinkRail({ accessAnchor }: { accessAnchor?: string }) {
  const { scrollable } = useScrollProgress();
  return (
    <nav aria-label="Quick links" data-chrome className="fixed top-1/2 right-6 z-40 hidden -translate-y-1/2 flex-col gap-2 md:flex">
      {GITHUB_URL ? (
        <RailButton label="Source code on GitHub" href={GITHUB_URL}>
          <GitHub size={15} />
        </RailButton>
      ) : null}
      {accessAnchor ? (
        <RailButton label="Request access" onClick={() => scrollToTarget(accessAnchor)}>
          <Mail size={15} />
        </RailButton>
      ) : null}
      {scrollable ? (
        <RailButton label="Back to top" onClick={() => scrollToTarget(0)}>
          <ArrowUp size={15} />
        </RailButton>
      ) : null}
    </nav>
  );
}

/** Bottom-right "Scroll down" hint; hides near the end or when nothing scrolls. */
export function ScrollHint() {
  const { progress, scrollable } = useScrollProgress();
  const visible = scrollable && progress < 0.97;
  return (
    <div
      aria-hidden
      data-chrome
      className={`pointer-events-none fixed right-5 bottom-5 z-40 hidden items-center gap-1.5 rounded-full border border-line bg-ink-900/70 px-3 py-1.5 text-[12px] backdrop-blur-md transition-opacity duration-500 md:flex ${visible ? "opacity-100" : "opacity-0"}`}
    >
      <ArrowDown size={13} className="text-text" />
      <span className="text-text">Scroll</span>
      <span className="text-text-dim">down</span>
    </div>
  );
}

/** The fixed overlays every page carries. */
export function PageChrome({ accessAnchor }: { accessAnchor?: string }) {
  return (
    <>
      <ScrollMeter />
      <LinkRail {...(accessAnchor ? { accessAnchor } : {})} />
      <ScrollHint />
    </>
  );
}
