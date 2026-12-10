"use client";

import { type HTMLAttributes, type ReactNode, type RefObject, useEffect, useRef } from "react";

import { Button, ButtonLink } from "@/components/ui/button";
import { Eyebrow, GlassCard, Headline } from "@/components/ui/glass";
import { ArrowRight } from "@/components/ui/icons";
import { scrollToTarget } from "@/lib/scroll";

import { AccessForm } from "./access-form";
import { FederationArt, LedgerArt, UnlearnArt } from "./card-art";
import { useScene, useScrollScene } from "./motion";
import { StaticArt } from "./static-art";
import { story } from "./story";

/* ----------------------------------------------------------------- layout helpers */

/** A tall section with a pinned (sticky) viewport while animating; a normal block otherwise. */
function Scene({
  id,
  height,
  sectionRef,
  label,
  children,
}: {
  id: string;
  height: string;
  sectionRef: React.RefObject<HTMLElement | null>;
  label: string;
  children: ReactNode;
}) {
  const { animate } = useScene();
  return (
    <section id={id} ref={sectionRef} aria-label={label} className={`relative ${animate ? height : ""}`}>
      <div
        data-scene-frame
        className={animate ? "sticky top-0 h-svh overflow-hidden" : "relative flex min-h-svh flex-col justify-center overflow-hidden py-24"}
      >
        {children}
      </div>
    </section>
  );
}

/** Overlapping layers while animating; stacked blocks otherwise. */
function Layer({ className = "", children, ...props }: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  const { animate } = useScene();
  return (
    <div className={`${animate ? "absolute inset-0" : "relative py-10"} ${className}`} {...props}>
      {children}
    </div>
  );
}

/** A paragraph whose words light up with scroll; one word is set in the serif accent. */
function Words({ text, accent, className = "" }: { text: string; accent: string; className?: string }) {
  return (
    <p className={className}>
      {text.split(" ").map((word, i) => {
        const bare = word.replace(/[.,:;]$/, "");
        return (
          <span key={i} data-word className="inline-block whitespace-pre">
            {bare === accent ? (
              <>
                <span className="accent text-glow-100">{bare}</span>
                {word.slice(bare.length)}
              </>
            ) : (
              word
            )}{" "}
          </span>
        );
      })}
    </p>
  );
}

/*
 * Order on every screen: the scene arrives first (driven by scroll, in scene/*), and
 * only then does the text fade in; text leaves before the next scene moves in. The
 * pin windows below are matched to the scene timings noted in each scene file.
 */

/* ----------------------------------------------------------------- a) hero */

/** Publish the hero stage box (relative to the pinned viewport) so the WebGL cube rests in it. */
function useHeroStage(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    const frame = element?.closest<HTMLElement>("[data-scene-frame]");
    if (!element || !frame) return;
    const measure = () => {
      const box = element.getBoundingClientRect();
      const view = frame.getBoundingClientRect();
      if (!view.width || !view.height) return;
      story.stage = {
        cx: (box.left + box.width / 2 - view.left) / view.width,
        cy: (box.top + box.height / 2 - view.top) / view.height,
        w: box.width / view.width,
        h: box.height / view.height,
      };
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [ref]);
}

export function HeroSection() {
  const ref = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  useHeroStage(stage);
  // The copy's entrance waits for the cube (data-intro, see globals.css); it leaves
  // before the cube glides to the centre for the cards.
  useScrollScene(ref, "hero", [{ targets: "[data-hero-copy]", from: 0, to: 0.2, hidden: { opacity: 0, y: -40 }, immediate: true }]);

  return (
    <Scene id="top" height="h-[190vh]" sectionRef={ref} label="Introduction">
      <div className="relative z-10 mx-auto flex h-full w-full max-w-[1320px] flex-col justify-center gap-2 px-6 pt-20 pb-4 md:px-12 lg:grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:items-center lg:gap-10 lg:pt-0 lg:pb-0">
        <div data-hero-copy className="text-center lg:text-left">
          <div data-intro className="[--intro:0]">
            <Eyebrow>Federated unlearning · research prototype</Eyebrow>
          </div>
          <div data-intro className="[--intro:1]">
            <Headline
              as="h1"
              before="Federated AI that can"
              accent="forget"
              after="."
              className="mt-6 text-[clamp(42px,7.4vw,96px)] lg:text-[clamp(56px,5.6vw,92px)]"
            />
          </div>
          <p data-intro className="mx-auto mt-6 max-w-[52ch] text-[15px] leading-relaxed text-text/80 [--intro:2] lg:mx-0">
            Simulated hospitals train one medical-image classifier together without sharing images. When one asks to
            leave, FedErase removes its influence, checks the result against a model retrained without it, and records
            every step.
          </p>
          <div data-intro className="mt-8 flex flex-wrap items-center justify-center gap-3 [--intro:3] lg:justify-start">
            <Button size="lg" onClick={() => scrollToTarget("#request-access")}>
              Request access <ArrowRight size={16} />
            </Button>
            <ButtonLink variant="ghost" size="lg" href="/login">
              Sign in
            </ButtonLink>
          </div>
        </div>
        {/* The cube's place: beside the copy on wide screens, below it on narrow ones. */}
        <div ref={stage} data-hero-stage aria-hidden className="relative h-[28vh] w-full shrink-0 lg:h-[52vh]">
          <StaticArt kind="hero" />
        </div>
      </div>
    </Scene>
  );
}

/* ----------------------------------------------------------------- b) three cards */

const CARDS = [
  {
    title: "Train together",
    body: "Simulated hospitals run federated rounds on their own partitions of a public dataset. Only model updates leave a site.",
    art: <FederationArt />,
  },
  {
    title: "Track contributions",
    body: "Every round stores each hospital's update with its SHA-256, size and round, so its influence can be traced later.",
    art: <LedgerArt />,
  },
  {
    title: "Unlearn on request",
    body: "A hospital admin files a request, a different admin approves it, and the platform removes that hospital's influence.",
    art: <UnlearnArt />,
  },
];

export function CardsSection() {
  const ref = useRef<HTMLElement>(null);
  // The cube reaches the centre as the section pins; then the cards rise over it.
  useScrollScene(ref, "cards", [{ targets: "[data-card]", from: 0.05, to: 0.78, hidden: { opacity: 0, y: 80 }, stagger: 0.12 }]);
  return (
    <Scene id="features" height="h-[230vh]" sectionRef={ref} label="What FedErase does">
      <div className="relative z-10 mx-auto flex h-full w-full max-w-[1180px] items-center px-5">
        <ul className="grid w-full grid-cols-1 gap-4 md:grid-cols-3 md:gap-6">
          {CARDS.map((card, i) => (
            <li key={card.title} data-card className={i === 1 ? "md:translate-y-12" : ""}>
              <GlassCard
                className={`flex h-full flex-col items-center px-6 pt-6 pb-7 text-center md:min-h-[min(54vh,460px)] ${i === 1 ? "backdrop-blur-[30px]" : ""}`}
              >
                <div className="hidden h-[42%] w-full max-w-[220px] md:block">{card.art}</div>
                <h3 className="mt-2 text-[22px] tracking-tight md:mt-auto md:text-[26px]">{card.title}</h3>
                <p className="mt-3 max-w-[32ch] text-[13px] leading-relaxed text-text-muted">{card.body}</p>
              </GlassCard>
            </li>
          ))}
        </ul>
      </div>
    </Scene>
  );
}

/* ----------------------------------------------------------------- c) cube splits + intro */

export function MissionSection() {
  const ref = useRef<HTMLElement>(null);
  // The glass cube grows and holds (pin 0.04-0.62); the text sits inside it, then
  // leaves before the cube splits (0.66-0.95).
  useScrollScene(ref, "mission", [
    { targets: "[data-m]", from: 0.28, to: 0.62, hidden: { opacity: 0, y: 24, filter: "blur(6px)" }, stagger: 0.14 },
  ]);
  return (
    <Scene id="about" height="h-[280vh]" sectionRef={ref} label="What FedErase is">
      <StaticArt kind="mission" />
      <div className="relative z-10 mx-auto flex h-full max-w-[1280px] items-center justify-center px-6 pb-[8vh] text-center md:px-16">
        <div className="max-w-[34ch]">
          <div data-m>
            <Eyebrow>What it is</Eyebrow>
          </div>
          <div data-m>
            <Headline
              before="FedErase is a platform for"
              accent="federated"
              after=" unlearning: one shared model, many contributors, and a way to take a contribution back out."
              className="mt-5 text-[clamp(22px,2.4vw,34px)] leading-[1.18] drop-shadow-[0_2px_24px_rgb(0_3_18/0.9)]"
            />
          </div>
        </div>
      </div>
    </Scene>
  );
}

/* ----------------------------------------------------------------- d) streaks, star, warp */

export function WarpSection() {
  const ref = useRef<HTMLElement>(null);
  // Arcs sweep in first (pin 0-0.08); the star grows (0.36-0.46) before the second
  // text; the flash and tunnel (0.69+) run with no text on screen.
  useScrollScene(
    ref,
    "warp",
    [
      { targets: "[data-w1]", from: 0.1, to: 0.34 },
      { targets: "[data-w2]", from: 0.47, to: 0.66, stagger: 0.16 },
    ],
    (tl, q) => {
      tl.fromTo(q("[data-w1] [data-word]"), { opacity: 0.22 }, { opacity: 1, stagger: 0.0035, duration: 0.03 }, 0.11);
    },
  );
  return (
    <Scene id="mission" height="h-[340vh]" sectionRef={ref} label="Our mission">
      <StaticArt kind="warp" />
      <Layer className="z-10 flex items-center justify-center px-6">
        <div data-w1 className="max-w-[36ch] text-center">
          <Eyebrow>Our mission</Eyebrow>
          <Words
            accent="forgetting"
            className="mt-5 text-[clamp(20px,2.1vw,30px)] leading-[1.3] tracking-tight drop-shadow-[0_2px_20px_rgb(0_3_18/0.9)]"
            text="Make forgetting a routine, measurable operation in federated learning: pick a method that fits the resources at hand, check it against a model retrained without the data, and keep a record anyone with access can verify."
          />
        </div>
      </Layer>
      {/* Beside the star (which sits left of centre), not on top of it. */}
      <Layer className="z-10 flex items-start justify-center px-6 pt-[16vh] md:items-center md:justify-end md:px-20 md:pt-0">
        <div className="max-w-[32ch]">
          <div data-w2>
            <Headline before="Influence," accent="removed" after=" on request." className="text-[clamp(30px,4vw,56px)] drop-shadow-[0_2px_24px_rgb(0_3_18/0.85)]" />
          </div>
          <div data-w2 className="mt-6">
            <Eyebrow>Escalation ladder</Eyebrow>
            <p className="mt-4 text-[14px] leading-relaxed text-text/85 drop-shadow-[0_2px_14px_rgb(0_3_18/0.95)]">
              If a result fails verification, FedErase escalates to a costlier method, up to retraining without the
              hospital, and only promotes a model that passes.
            </p>
          </div>
        </div>
      </Layer>
    </Scene>
  );
}

/* ----------------------------------------------------------------- d) how it works */

const STEPS = [
  { title: "Train", body: "Hospitals run federated rounds; the server averages their updates (FedAvg).", emits: "fl.round_started · fl.client_update · fl.round_aggregated" },
  { title: "Record", body: "Each update is stored per hospital and round, with its SHA-256 and size.", emits: "contribution records" },
  { title: "Request", body: "A hospital admin submits a deletion request after a fresh identity check.", emits: "deletion request · step-up" },
  { title: "Adapt", body: "A policy picks a strategy for the available compute, bandwidth and urgency.", emits: "policy.decided + reason codes" },
  { title: "Unlearn", body: "The chosen method removes that hospital's influence, then repairs utility.", emits: "unlearn.step · repair.round" },
  { title: "Verify", body: "Forgetting, utility and distance are compared with a retrained model. Fail: escalate.", emits: "verify.metrics · escalation.triggered" },
];

export function HowSection() {
  const ref = useRef<HTMLElement>(null);
  // The tunnel has faded by the time the section pins; then title, panel and steps.
  useScrollScene(ref, "how", [
    { targets: "[data-h-title]", from: 0.04, to: 0.84 },
    { targets: "[data-panel]", from: 0.04, to: 0.84, hidden: { opacity: 0, y: 90 }, delay: 0.2 },
    { targets: "[data-step]", from: 0.04, to: 0.84, hidden: { opacity: 0, y: 14 }, delay: 0.45, stagger: 0.08 },
  ]);
  return (
    <Scene id="how" height="h-[230vh]" sectionRef={ref} label="How it works">
      {/* Vertical light beam meeting the panel's top edge (reference). */}
      <div aria-hidden className="pointer-events-none absolute top-0 left-1/2 h-[46vh] w-[34vw] -translate-x-1/2 bg-[radial-gradient(50%_100%_at_50%_100%,rgb(111_183_255/0.55),transparent_70%)]" />
      <div aria-hidden className="pointer-events-none absolute top-0 left-1/2 h-[44vh] w-[3px] -translate-x-1/2 bg-[linear-gradient(transparent,#fff)] shadow-[0_0_24px_6px_rgb(191_239_255/0.75)]" />
      <div className="relative z-10 mx-auto flex h-full max-w-[1280px] flex-col justify-center px-6 md:px-16">
        <div data-h-title className="max-w-[30ch]">
          <Eyebrow>How it works</Eyebrow>
          <Headline before="From training to" accent="verified" after=" forgetting." className="mt-4 text-[clamp(28px,3.2vw,46px)]" />
        </div>
        <GlassCard data-panel className="mt-8 rounded-[28px] border-line-strong p-4 shadow-[0_-12px_80px_-20px_rgb(111_183_255/0.55),var(--shadow-glass)] md:p-6">
          <ol className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
            {STEPS.map((step, i) => (
              <li key={step.title} data-step className="rounded-2xl border border-line bg-ink-900/50 p-4">
                <span className="accent text-[15px] text-glow-300">{String(i + 1).padStart(2, "0")}</span>
                <h3 className="mt-1 text-[17px] tracking-tight">{step.title}</h3>
                <p className="mt-2 text-[12.5px] leading-relaxed text-text-muted">{step.body}</p>
                <p className="mt-3 font-mono text-[10.5px] leading-snug text-glow-300/80">{step.emits}</p>
              </li>
            ))}
          </ol>
          <p className="mt-4 px-1 text-[12px] text-text-dim">
            Each step is recorded as a job event and in the hash-chained audit log.
          </p>
        </GlassCard>
      </div>
    </Scene>
  );
}

/* ----------------------------------------------------------------- e) cube grid */

export function GridSection() {
  const ref = useRef<HTMLElement>(null);
  // The grid has risen by the time the section pins; then the panel and its text.
  useScrollScene(ref, "grid", [
    { targets: "[data-g-panel]", from: 0.08, to: 0.86, hidden: { opacity: 0, y: 30 } },
    { targets: "[data-g]", from: 0.08, to: 0.86, delay: 0.12 },
  ]);
  return (
    <Scene id="model" height="h-[230vh]" sectionRef={ref} label="The global model">
      <StaticArt kind="grid" />
      <div className="relative z-10 mx-auto flex h-full max-w-[1280px] items-end justify-end px-6 pb-[13vh] md:px-16">
        <div data-g-panel className="max-w-[38ch] rounded-3xl border border-line bg-ink-900/60 p-5 backdrop-blur-md md:p-6">
          <div data-g>
            <Eyebrow>The global model</Eyebrow>
          </div>
          <div data-g>
            <Headline before="Many sites, one" accent="model" after="." className="mt-4 text-[clamp(30px,3.6vw,52px)] drop-shadow-[0_2px_24px_rgb(0_3_18/0.9)]" />
          </div>
          <p data-g className="mt-4 text-[14px] leading-relaxed text-text/85 drop-shadow-[0_2px_14px_rgb(0_3_18/0.9)]">
            Each hospital trains on its own partition and sends only weight updates. The server averages them into the
            global model every round and keeps each update, so its influence can be traced.
          </p>
          <p data-g className="mt-4 inline-flex items-center gap-2 rounded-full border border-line bg-ink-900/60 px-3 py-1 text-[11.5px] text-text-muted">
            <span className="rounded-full bg-text/10 px-1.5 py-px text-[10px] tracking-wide text-text uppercase">Decorative</span>
            The bright centre cube stands for the global model. No live data.
          </p>
        </div>
      </div>
    </Scene>
  );
}

/* ----------------------------------------------------------------- f) mosaic + honesty */

const PRINCIPLES = [
  { title: "Approximate", body: "Methods remove a hospital's influence approximately. We never claim proof of deletion." },
  { title: "Measured", body: "A new model is promoted only if it passes verification against a model retrained without that hospital." },
  { title: "Auditable", body: "Requests, approvals, jobs and promotions are chained with SHA-256 in an append-only log." },
];

export function HonestySection() {
  const ref = useRef<HTMLElement>(null);
  // The mosaic fills in while the section arrives; then one statement, in order.
  useScrollScene(ref, "honesty", [
    { targets: "[data-f-title]", from: 0.08, to: 0.9, hidden: { opacity: 0, y: 24, filter: "blur(8px)" } },
    { targets: "[data-f]", from: 0.08, to: 0.9, delay: 0.25, stagger: 0.12 },
  ]);
  return (
    <Scene id="honesty" height="h-[240vh]" sectionRef={ref} label="What we claim, and what we don't">
      <StaticArt kind="honesty" />
      <Layer className="z-10 flex flex-col items-center justify-center px-6 text-center">
        <div data-f-title>
          <Headline before="Unlearning here is" accent="approximate" after="." className="text-[clamp(32px,4.6vw,64px)] drop-shadow-[0_2px_30px_rgb(0_3_18/0.85)]" />
        </div>
        <p data-f className="mt-5 max-w-[58ch] text-[14.5px] leading-relaxed text-text/85 drop-shadow-[0_2px_14px_rgb(0_3_18/0.95)]">
          <span className="text-text">Every claim comes with numbers:</span> each deletion request reports forgetting,
          utility, distance to a model retrained without that hospital, and the cost, side by side.
        </p>
        <ul className="mt-8 grid max-w-[1040px] grid-cols-1 gap-3 text-left md:grid-cols-3 md:gap-4">
          {PRINCIPLES.map((p) => (
            <li key={p.title} data-f>
              <div className="h-full rounded-2xl border border-line-strong bg-ink-900/72 p-5 backdrop-blur-md">
                <h3 className="accent text-[22px] text-glow-100">{p.title}</h3>
                <p className="mt-2 text-[13px] leading-relaxed text-text/80">{p.body}</p>
              </div>
            </li>
          ))}
        </ul>
        <p data-f className="mt-6 max-w-[62ch] rounded-full border border-line bg-ink-900/85 px-4 py-1.5 text-[12px] text-text/85 backdrop-blur-md">
          &ldquo;Hospitals&rdquo; are partitions of MedMNIST, a public, de-identified dataset. No real patient data is used.
        </p>
      </Layer>
    </Scene>
  );
}

/* ----------------------------------------------------------------- g) globe + request access */

export function AccessSection() {
  const ref = useRef<HTMLElement>(null);
  const { animate } = useScene();
  // The globe arrives before the copy; it dims (pin 0.3-0.42) before the form shows.
  useScrollScene(ref, "access", [
    { targets: "[data-a1]", from: 0.05, to: 0.3 },
    { targets: "[data-a2]", from: 0.38, to: 2, hidden: { opacity: 0, scale: 0.94 } },
  ]);

  /** Keyboard users can reach the form before scrolling to it: bring it into view. */
  const revealForm = () => {
    const section = ref.current;
    if (!animate || !section) return;
    const form = section.querySelector<HTMLElement>("[data-a2]");
    if (form && Number(getComputedStyle(form).opacity) < 0.5) scrollToTarget("#request-access");
  };

  return (
    <Scene id="access" height="h-[220vh]" sectionRef={ref} label="Request access">
      <span id="request-access" aria-hidden className={animate ? "pointer-events-none absolute top-[60vh] h-px w-px" : "absolute top-0"} />
      <StaticArt kind="globe" />
      <Layer className="z-10 flex flex-col items-center justify-center px-6 text-center">
        <div data-a1>
          <Eyebrow>Request access</Eyebrow>
        </div>
        <div data-a1>
          <Headline before="Want to see it" accent="run" after="?" className="mt-5 text-[clamp(34px,4.6vw,64px)] drop-shadow-[0_2px_30px_rgb(0_3_18/0.85)]" />
        </div>
        <p data-a1 className="mt-4 max-w-[46ch] text-[14px] leading-relaxed text-text-muted">
          There&rsquo;s no public sign-up. Tell us who you are and a platform admin will follow up with an invitation.
        </p>
        {animate ? (
          <div data-a1 className="mt-7">
            <Button variant="light" size="lg" className="min-w-[280px]" onClick={() => scrollToTarget("#request-access")}>
              Open the request form
            </Button>
          </div>
        ) : null}
      </Layer>
      <Layer className="z-10 flex items-center justify-center px-4">
        <div
          data-a2
          onFocusCapture={revealForm}
          className="glass flex w-full max-w-[640px] items-center justify-center rounded-[32px] px-6 py-8 md:aspect-square md:w-[min(82vh,640px)] md:rounded-full md:px-[11%] md:py-[9%] md:shadow-[0_0_0_1px_rgb(191_239_255/0.35),0_0_80px_rgb(111_183_255/0.35),var(--shadow-glass)]"
        >
          <AccessForm />
        </div>
      </Layer>
    </Scene>
  );
}
