"use client";

import { mulberry32 } from "./story";
import { useScene } from "./motion";

/** An isometric cube built from 3x3 rhombi per face (SVG, no WebGL). */
function IsoCube({ size = 260, glow = 1 }: { size?: number; glow?: number }) {
  const faces = [
    { id: "top", points: (i: number, j: number) => iso(i, j, 0, "top") },
    { id: "left", points: (i: number, j: number) => iso(i, j, 0, "left") },
    { id: "right", points: (i: number, j: number) => iso(i, j, 0, "right") },
  ];
  const random = mulberry32(9);
  return (
    <svg width={size} height={size} viewBox="-120 -130 240 260" aria-hidden className="overflow-visible">
      <defs>
        <filter id="cube-glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation={6 * glow} result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <g filter="url(#cube-glow)">
        {faces.flatMap((face) =>
          [0, 1, 2].flatMap((i) =>
            [0, 1, 2].map((j) => {
              const roll = random();
              const fill =
                face.id === "top"
                  ? roll > 0.7 ? "#e8f6ff" : roll > 0.35 ? "#6fb7ff" : "#2f6fe8"
                  : face.id === "left"
                    ? roll > 0.75 ? "#bfefff" : roll > 0.4 ? "#2771e8" : "#0d2a8a"
                    : roll > 0.8 ? "#9fd2ff" : roll > 0.45 ? "#1f3fff" : "#0a1552";
              return (
                <polygon
                  key={`${face.id}-${i}-${j}`}
                  points={face.points(i, j)}
                  fill={fill}
                  fillOpacity={0.92}
                  stroke="#bfefff"
                  strokeOpacity={0.35}
                  strokeWidth={0.8}
                />
              );
            }),
          ),
        )}
      </g>
    </svg>
  );
}

/** Corner points of cell (i, j) on one visible face of an isometric cube. */
function iso(i: number, j: number, _k: number, face: "top" | "left" | "right"): string {
  const s = 34; // cell edge
  const cos = Math.cos(Math.PI / 6);
  const sin = Math.sin(Math.PI / 6);
  const project = (x: number, y: number, z: number) => [(x - y) * cos * s, (x + y) * sin * s - z * s];
  let quad: number[][];
  if (face === "top") quad = [[i, j, 3], [i + 1, j, 3], [i + 1, j + 1, 3], [i, j + 1, 3]];
  else if (face === "left") quad = [[i, 3, 3 - j], [i + 1, 3, 3 - j], [i + 1, 3, 2 - j], [i, 3, 2 - j]];
  else quad = [[3, i, 3 - j], [3, i + 1, 3 - j], [3, i + 1, 2 - j], [3, i, 2 - j]];
  return quad
    .map(([x, y, z]) => project(x! - 1.5, y! - 1.5, z! - 1.5).map((v) => v.toFixed(1)).join(","))
    .join(" ");
}

function Mosaic() {
  const random = mulberry32(31);
  return (
    <div aria-hidden className="absolute inset-0 grid grid-cols-[repeat(16,1fr)] gap-[3px] bg-indigo-600 p-[3px] opacity-80">
      {Array.from({ length: 16 * 10 }, (_, i) => {
        const roll = random();
        return (
          <span
            key={i}
            className="rounded-[2px]"
            style={{
              background: roll > 0.55 ? "#9fb4ff" : roll > 0.3 ? "#2771e8" : "#190b84",
              opacity: 0.45 + roll * 0.55,
            }}
          />
        );
      })}
    </div>
  );
}

export type ArtKind = "hero" | "mission" | "warp" | "how" | "grid" | "honesty" | "globe";

/**
 * Static stand-ins for the WebGL scenes: shown while the canvas loads and kept
 * when the user prefers reduced motion or the browser has no WebGL.
 */
export function StaticArt({ kind }: { kind: ArtKind }) {
  const { canvasReady } = useScene();
  const base = `pointer-events-none absolute inset-0 -z-0 flex items-center justify-center transition-opacity duration-700 ${canvasReady ? "opacity-0" : "opacity-100"}`;
  switch (kind) {
    case "hero":
      return (
        <div aria-hidden className={base}>
          <div className="mt-[34vh] opacity-90">
            <IsoCube size={300} />
          </div>
        </div>
      );
    case "mission":
      return (
        <div aria-hidden className={`${base} justify-end gap-6 pr-[6vw]`}>
          <IsoCube size={300} glow={1.4} />
          <IsoCube size={180} glow={1.4} />
          <IsoCube size={110} glow={1.4} />
        </div>
      );
    case "warp":
      return (
        <div
          aria-hidden
          className={base}
          style={{
            background:
              "radial-gradient(circle at 50% 50%, rgb(191 239 255 / 0.9) 0 2%, rgb(111 183 255 / 0.45) 6%, transparent 30%), repeating-conic-gradient(from 0deg, rgb(47 158 255 / 0.18) 0deg 1.2deg, transparent 1.2deg 9deg)",
          }}
        />
      );
    case "how":
      return null;
    case "grid":
      return (
        <div aria-hidden className={base}>
          <div className="grid -translate-y-[6vh] rotate-x-[55deg] rotate-z-45 grid-cols-7 gap-2 [transform-style:preserve-3d]">
            {Array.from({ length: 49 }, (_, i) => (
              <span
                key={i}
                className={`h-10 w-10 rounded-md border border-glow-300/30 ${i === 24 ? "bg-glow-100 shadow-[0_0_60px_20px_rgb(191_239_255/0.6)]" : i % 5 === 0 ? "bg-blue-400/70" : "bg-blue-700/40"}`}
              />
            ))}
          </div>
        </div>
      );
    case "honesty":
      return (
        <div aria-hidden className={base}>
          <Mosaic />
        </div>
      );
    case "globe":
      return (
        <div aria-hidden className={base}>
          <div
            className="aspect-square w-[min(78vh,86vw)] rounded-full"
            style={{
              background:
                "radial-gradient(circle, rgb(191 239 255 / 0.55) 0.9px, transparent 1.3px) 0 0 / 11px 11px, radial-gradient(circle at 50% 50%, rgb(10 21 82 / 0.9), rgb(0 3 18 / 0.95) 70%)",
              boxShadow: "0 0 0 1px rgb(191 239 255 / 0.5), 0 0 60px 6px rgb(111 183 255 / 0.45), inset 0 0 80px rgb(111 183 255 / 0.35)",
              maskImage: "radial-gradient(circle, black 69%, transparent 70.5%)",
            }}
          />
        </div>
      );
  }
}
