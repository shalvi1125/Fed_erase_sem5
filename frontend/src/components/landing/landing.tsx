"use client";

import dynamic from "next/dynamic";
import { Component, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

import { PageChrome } from "@/components/chrome/chrome";
import { TopNav } from "@/components/chrome/top-nav";
import { NavAuthActions } from "@/components/nav-auth-actions";
import { useLiteDevice, useReducedMotion, useWebGLSupport } from "@/lib/hooks";

import { Footer } from "./footer";
import { PointerTracker, SceneContext, type SceneContextValue, SmoothScroll } from "./motion";
import {
  AccessSection,
  CardsSection,
  GridSection,
  HeroSection,
  HonestySection,
  HowSection,
  MissionSection,
  WarpSection,
} from "./sections";

/** The WebGL scene is a separate chunk, fetched only when it will be used. */
const StoryCanvas = dynamic(() => import("./scene/story-canvas"), { ssr: false, loading: () => null });

/** If WebGL fails at runtime (context lost, shader error), keep the static art. */
class SceneBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onError();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Wait for an idle moment so the canvas doesn't compete with first paint. */
function useIdle(enabled: boolean): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    if ("requestIdleCallback" in window) {
      const handle = window.requestIdleCallback(() => setIdle(true), { timeout: 1200 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = setTimeout(() => setIdle(true), 300);
    return () => clearTimeout(timer);
  }, [enabled]);
  return idle;
}

const LANDING_LINKS = [
  { label: "Features", href: "#features" },
  { label: "How it works", href: "#how" },
  { label: "Honesty", href: "#honesty" },
  { label: "Request access", href: "#request-access" },
];

/** The scroll-driven landing page. */
export function Landing() {
  const reduced = useReducedMotion();
  const webgl = useWebGLSupport();
  const lite = useLiteDevice();
  const [failed, setFailed] = useState(false);
  const [canvasReady, setCanvasReady] = useState(false);

  const mode = reduced || webgl === false || failed ? "static" : webgl === null ? "pending" : "webgl";
  const idle = useIdle(mode === "webgl");
  const onReady = useCallback(() => setCanvasReady(true), []);
  const onError = useCallback(() => {
    setFailed(true);
    setCanvasReady(false);
  }, []);

  const scene = useMemo<SceneContextValue>(
    () => ({ mode, canvasReady: mode === "webgl" && canvasReady, lite, animate: !reduced }),
    [mode, canvasReady, lite, reduced],
  );

  return (
    <SceneContext.Provider value={scene}>
      <SmoothScroll enabled={!reduced} />
      <PointerTracker />
      <div aria-hidden className="glow-field fixed inset-0 -z-10" />
      {mode === "webgl" && idle ? (
        <div aria-hidden className={`fixed inset-0 z-0 transition-opacity duration-1000 ${canvasReady ? "opacity-100" : "opacity-0"}`}>
          <SceneBoundary onError={onError}>
            <StoryCanvas lite={lite} onReady={onReady} />
          </SceneBoundary>
        </div>
      ) : null}
      <TopNav links={LANDING_LINKS} right={<NavAuthActions />} />
      <main id="main" className="relative z-10">
        <HeroSection />
        <CardsSection />
        <MissionSection />
        <WarpSection />
        <HowSection />
        <GridSection />
        <HonestySection />
        <AccessSection />
      </main>
      <Footer />
      <PageChrome accessAnchor="#request-access" />
    </SceneContext.Provider>
  );
}
