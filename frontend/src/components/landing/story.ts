/**
 * Scroll state shared between the DOM sections (writers, via ScrollTrigger) and the
 * WebGL scene (reader, every frame). A plain mutable object: no React re-renders.
 *
 * view: 0 when the section's top reaches the viewport bottom, 1 when its bottom
 *       leaves the viewport top.
 * pin:  0 when the section's top reaches the viewport top, 1 when its bottom reaches
 *       the viewport bottom (the range during which its sticky panel is pinned).
 */
export const SECTIONS = ["hero", "cards", "mission", "warp", "how", "grid", "honesty", "access"] as const;
export type SectionId = (typeof SECTIONS)[number];

export interface SectionProgress {
  view: number;
  pin: number;
}

/**
 * Where the hero cube rests, as fractions of the viewport (centre x/y, width, height).
 * The hero layout owns this box (`data-hero-stage`) so the cube never sits behind text.
 */
export interface Stage {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

export const story = {
  sections: Object.fromEntries(SECTIONS.map((id) => [id, { view: 0, pin: 0 }])) as Record<SectionId, SectionProgress>,
  /** Normalised pointer position (-1..1) for a little parallax. */
  pointer: { x: 0, y: 0 },
  stage: { cx: 0.72, cy: 0.52, w: 0.4, h: 0.55 } as Stage,
};

export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
/** Map p from [a, b] onto [0, 1], clamped. */
export const range = (p: number, a: number, b: number): number => clamp01((p - a) / (b - a));
export const smooth = (x: number): number => x * x * (3 - 2 * x);
export const easeOutCubic = (x: number): number => 1 - (1 - x) ** 3;
export const easeInOutCubic = (x: number): number => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Is any part of the section on screen? */
export const onScreen = (id: SectionId): boolean => {
  const { view } = story.sections[id];
  return view > 0 && view < 1;
};

/** Deterministic PRNG so decorative layouts are identical on every load. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
