"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { getServerSnapshot, getSnapshot, type SessionState, subscribe } from "@/lib/auth/session";

/** The current session (re-renders on login, refresh, expiry and logout). */
export function useSession(): SessionState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** A media query that is false during SSR and the first client render. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

export const useReducedMotion = (): boolean => useMediaQuery("(prefers-reduced-motion: reduce)");

/** Phones and coarse-pointer tablets get the lite scene. */
export const useLiteDevice = (): boolean => useMediaQuery("(max-width: 767px), (pointer: coarse)");

let webgl: boolean | undefined;

/** Probe once per page load: can this browser create a WebGL context? */
function detectWebGL(): boolean {
  if (webgl === undefined) {
    try {
      const canvas = document.createElement("canvas");
      webgl = Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
    } catch {
      webgl = false;
    }
  }
  return webgl;
}

const noSubscription = () => () => undefined;

/** Whether this browser can create a WebGL context; null during SSR and hydration. */
export function useWebGLSupport(): boolean | null {
  return useSyncExternalStore<boolean | null>(noSubscription, detectWebGL, () => null);
}

/** Page scroll progress 0..1 (native scroll events; Lenis drives native scroll). */
export function useScrollProgress(): { progress: number; scrollable: boolean } {
  const [value, setValue] = useState({ progress: 0, scrollable: false });
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const progress = max > 0 ? Math.min(Math.max(window.scrollY / max, 0), 1) : 0;
      setValue((previous) =>
        Math.abs(previous.progress - progress) < 0.001 && previous.scrollable === max > 8
          ? previous
          : { progress, scrollable: max > 8 },
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
    };
  }, []);
  return value;
}
