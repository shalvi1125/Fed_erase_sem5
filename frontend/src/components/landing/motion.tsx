"use client";

import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import { createContext, type RefObject, useContext, useEffect, useLayoutEffect } from "react";

import { setLenis } from "@/lib/scroll";

import { type SectionId, story } from "./story";

gsap.registerPlugin(ScrollTrigger);

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export type SceneMode = "pending" | "webgl" | "static";

export interface SceneContextValue {
  /** static = reduced motion or no WebGL; pending = still deciding. */
  mode: SceneMode;
  /** The WebGL canvas has rendered its first frames (it fades in). */
  canvasReady: boolean;
  /** Phones / coarse pointers get the lite scene. */
  lite: boolean;
  /** Scroll-driven text animation is allowed (not reduced motion). */
  animate: boolean;
}

export const SceneContext = createContext<SceneContextValue>({
  mode: "pending",
  canvasReady: false,
  lite: false,
  animate: false,
});

export const useScene = (): SceneContextValue => useContext(SceneContext);

/** Lenis smooth scrolling, driven by GSAP's ticker and feeding ScrollTrigger. */
export function SmoothScroll({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    if (!enabled) return;
    const lenis = new Lenis({ lerp: 0.085, wheelMultiplier: 0.9 });
    setLenis(lenis);
    lenis.on("scroll", ScrollTrigger.update);
    const tick = (time: number) => lenis.raf(time * 1000);
    gsap.ticker.add(tick);
    gsap.ticker.lagSmoothing(0);
    return () => {
      gsap.ticker.remove(tick);
      lenis.destroy();
      setLenis(null);
    };
  }, [enabled]);
  return null;
}

/** Track the pointer for subtle parallax in the scene. */
export function PointerTracker() {
  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      story.pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
      story.pointer.y = (event.clientY / window.innerHeight) * 2 - 1;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, []);
  return null;
}

/**
 * A group of text elements that appears once the section's scene has arrived and
 * stays until shortly before the section scrolls away: shown while the section's
 * pin progress is in [from, to). Text fades in and out over a fixed time (not
 * scrubbed by scroll), so it is never left half-transparent when scrolling stops.
 */
export interface Beat {
  /** Selector, relative to the section. */
  targets: string;
  from: number;
  /** Default 0.9; past 1 keeps the text through the end of the section. */
  to?: number;
  /** Style while hidden; the shown style resets exactly these keys. */
  hidden?: gsap.TweenVars;
  /** Seconds between elements. */
  stagger?: number;
  /** Seconds to wait after the beat starts (e.g. a panel before its contents). */
  delay?: number;
  /** Already on screen at load (no entrance animation). */
  immediate?: boolean;
}

const HIDDEN: gsap.TweenVars = { opacity: 0, y: 32 };
const RESET: Record<string, string | number> = { opacity: 1, x: 0, y: 0, yPercent: 0, scale: 1, filter: "blur(0px)" };

function shownStyle(hidden: gsap.TweenVars): gsap.TweenVars {
  return Object.fromEntries(Object.keys(hidden).filter((key) => key in RESET).map((key) => [key, RESET[key]]));
}

/**
 * Register a landing section: its view/pin progress feeds the WebGL scene, and
 * (unless motion is reduced) its text beats appear after the scene has arrived.
 * `scrub` adds scroll-scrubbed effects on a timeline spanning the pinned range (0..1).
 */
export function useScrollScene(
  ref: RefObject<HTMLElement | null>,
  id: SectionId,
  beats: Beat[] = [],
  scrub?: (timeline: gsap.core.Timeline, q: (selector: string) => Element[]) => void,
) {
  const { animate } = useScene();
  useIsoLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const progress = story.sections[id];
    const q = gsap.utils.selector(element);
    const groups = animate
      ? beats.map((beat) => ({ beat, els: q(beat.targets) as HTMLElement[], on: null as boolean | null }))
      : [];
    const all = groups.flatMap((group) => group.els);
    const sync = (p: number) => {
      for (const group of groups) {
        const { beat, els } = group;
        const want = p >= beat.from && p < (beat.to ?? 0.9);
        if (want === group.on) continue;
        const first = group.on === null;
        group.on = want;
        const hidden = beat.hidden ?? HIDDEN;
        els.forEach((el) => void (el.style.pointerEvents = want ? "" : "none"));
        // Cancel the previous fade outright, including staggered parts still waiting on
        // their delay (overwrite only stops tweens that are already running).
        gsap.killTweensOf(els);
        if (first && (!want || beat.immediate)) {
          gsap.set(els, want ? shownStyle(hidden) : hidden);
        } else if (want) {
          // On a reload part-way down the page, let the scene fade in first.
          const delay = (beat.delay ?? 0) + (first ? 0.8 : 0);
          gsap.to(els, { ...shownStyle(hidden), duration: 1, ease: "power3.out", stagger: beat.stagger ?? 0.1, delay });
        } else {
          gsap.to(els, { ...hidden, duration: 0.5, ease: "power2.in", stagger: 0.03 });
        }
      }
    };
    const context = gsap.context(() => {
      ScrollTrigger.create({
        trigger: element,
        start: "top bottom",
        end: "bottom top",
        onUpdate: (self) => void (progress.view = self.progress),
        onRefresh: (self) => void (progress.view = self.progress),
      });
      ScrollTrigger.create({
        trigger: element,
        start: "top top",
        end: "bottom bottom",
        onUpdate: (self) => {
          progress.pin = self.progress;
          sync(self.progress);
        },
        onRefresh: (self) => {
          progress.pin = self.progress;
          sync(self.progress);
        },
      });
      if (animate && scrub) {
        const timeline = gsap.timeline({
          defaults: { ease: "none" },
          scrollTrigger: { trigger: element, start: "top top", end: "bottom bottom", scrub: 0.8 },
        });
        timeline.to({}, { duration: 1 }, 0); // fixes the timeline length at 1
        scrub(timeline, q);
      }
    }, element);
    return () => {
      context.revert();
      gsap.killTweensOf(all);
      gsap.set(all, { clearProps: "opacity,transform,filter,pointerEvents" });
    };
  }, [animate, id]);
}
