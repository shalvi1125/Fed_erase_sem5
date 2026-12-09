/**
 * Read a design token (a CSS custom property from src/styles/tokens.css) at runtime,
 * so WebGL materials use the same values as Tailwind. Falls back during SSR/tests.
 */
export function readToken(name: `--${string}`, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/** The colours the 3D scenes need, resolved once on the client. */
export function scenePalette() {
  return {
    ink: readToken("--color-ink-900", "#000312"),
    navy: readToken("--color-navy-700", "#0a1552"),
    indigo: readToken("--color-indigo-600", "#190b84"),
    blue: readToken("--color-blue-500", "#2771e8"),
    electric: readToken("--color-blue-700", "#1f3fff"),
    bright: readToken("--color-blue-400", "#2f9eff"),
    glow: readToken("--color-glow-300", "#6fb7ff"),
    core: readToken("--color-glow-100", "#bfefff"),
    text: readToken("--color-text", "#f4f7ff"),
  };
}

export type ScenePalette = ReturnType<typeof scenePalette>;

/** Hospital identity colours (fixed order; index = participant order). */
export function seriesColors(): string[] {
  return [
    readToken("--color-series-1", "#4f8bff"),
    readToken("--color-series-2", "#22b5a4"),
    readToken("--color-series-3", "#a978f5"),
  ];
}
