"use client";

import dynamic from "next/dynamic";
import { Component, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

import { PageChrome } from "@/components/chrome/chrome";
import { TopNav } from "@/components/chrome/top-nav";
import { NavAuthActions } from "@/components/nav-auth-actions";
import { useLiteDevice, useReducedMotion, useWebGLSupport } from "@/lib/hooks";

import { Footer } from "./footer";
import { PointerTracker, SceneContext, type SceneContextValue, type SceneMode, SmoothScroll } from "./motion";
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

/**
 * The hero copy waits for the cube to assemble. If the scene is slow to load (or
 * never signals), show the copy anyway after this long.
 */
const LOAD_FAILSAFE_MS = 5000;
const INTRO_FAILSAFE_MS = 3200;

/** Text is revealed once the scene has played its intro (or straight away without WebGL). */
function useReveal(mode: SceneMode, canvasReady: boolean): [boolean, () => void] {
  const [introDone, setIntroDone] = useState(false);
  const onIntro = useCallback(() => setIntroDone(true), []);
  useEffect(() => {
    if (introDone || mode === "static") return;
    // Reloaded part-way down the page: there is no hero intro to wait for.
    const midPage = window.scrollY > window.innerHeight * 0.6;
    const wait = midPage ? 0 : canvasReady ? INTRO_FAILSAFE_MS : LOAD_FAILSAFE_MS;
    const timer = setTimeout(() => setIntroDone(true), wait);
    return () => clearTimeout(timer);
  }, [introDone, mode, canvasReady]);
  return [introDone || mode === "static", onIntro];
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

  const mode: SceneMode = reduced || webgl === false || failed ? "static" : webgl === null ? "pending" : "webgl";
  const [revealed, onIntro] = useReveal(mode, canvasReady);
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
      {/* data-reveal gates the hero copy and page chrome (see globals.css): scene first, then text. */}
      <div data-reveal={revealed ? "in" : "out"}>
        <div aria-hidden className="glow-field fixed inset-0 -z-10" />
        {mode === "webgl" ? (
          <div aria-hidden className={`fixed inset-0 z-0 transition-opacity duration-700 ease-out ${canvasReady ? "opacity-100" : "opacity-0"}`}>
            <SceneBoundary onError={onError}>
              <StoryCanvas lite={lite} onReady={onReady} onIntro={onIntro} />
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
      </div>
    </SceneContext.Provider>
  );
}
