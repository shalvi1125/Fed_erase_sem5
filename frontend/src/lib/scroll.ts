import type Lenis from "lenis";

/** The landing page's Lenis instance (null elsewhere, or with reduced motion). */
let lenis: Lenis | null = null;

export function setLenis(instance: Lenis | null): void {
  lenis = instance;
}

/** Scroll to an element selector or a pixel offset, smoothly when Lenis runs. */
export function scrollToTarget(target: string | number): void {
  if (lenis) {
    lenis.scrollTo(target, { duration: 1.6 });
    return;
  }
  if (typeof target === "number") {
    window.scrollTo({ top: target, behavior: "auto" });
    return;
  }
  document.querySelector(target)?.scrollIntoView({ block: "start" });
}

/** Lit segments of the 10-step bracket meter: rounded, at least 1 once scrolling starts. */
export function meterSegments(progress: number, segments = 10): number {
  const clamped = Math.min(Math.max(progress, 0), 1);
  return clamped === 0 ? 0 : Math.max(1, Math.round(clamped * segments));
}
