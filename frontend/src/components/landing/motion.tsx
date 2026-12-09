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
  /** The WebGL canvas has rendered its first frame (static art can fade out). */
  canvasReady: boolean;
  /** Phones / coarse pointers get the lite scene. */
  lite: boolean;
  /** Scroll-scrubbed text animation is allowed (not reduced motion). */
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
 * Register a landing section: its view/pin progress feeds the WebGL scene, and
 * (unless motion is reduced) `build` adds scroll-scrubbed text animation to a
 * timeline that spans the section's pinned range on a 0..1 scale.
 */
export function useScrollScene(
  ref: RefObject<HTMLElement | null>,
  id: SectionId,
  build?: (timeline: gsap.core.Timeline, q: (selector: string) => Element[]) => void,
) {
  const { animate } = useScene();
  useIsoLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const progress = story.sections[id];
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
        onUpdate: (self) => void (progress.pin = self.progress),
        onRefresh: (self) => void (progress.pin = self.progress),
      });
      if (animate && build) {
        const timeline = gsap.timeline({
          defaults: { ease: "power2.out" },
          scrollTrigger: { trigger: element, start: "top top", end: "bottom bottom", scrub: 0.7 },
        });
        timeline.to({}, { duration: 1 }, 0); // fixes the timeline length at 1
        build(timeline, gsap.utils.selector(element));
      }
    }, element);
    return () => context.revert();
  }, [animate, id]);
}
