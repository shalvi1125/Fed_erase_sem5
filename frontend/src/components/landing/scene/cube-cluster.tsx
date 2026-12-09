"use client";

import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Color, type Group, type InstancedMesh, Object3D, Quaternion, Vector3 } from "three";

import type { ScenePalette } from "@/lib/tokens";

import { easeInOutCubic, easeOutCubic, lerp, mulberry32, range, smooth, story } from "../story";
import { GLOW, glowGlass, roundedCube } from "./materials";

const N = 27;
const ISO_X = Math.atan(1 / Math.SQRT2); // true isometric tilt
const INTRO_SECONDS = 2.6;
/** Most hero cubes are saturated deep blue, so overlapping copy stays legible. */
const CELL_BLUE = new Color(0.03, 0.15, 0.62);

interface Cell {
  home: Vector3;
  scatter: Vector3;
  spin: Quaternion;
  delay: number;
  glow: Color;
  drift: number;
}

function buildCells(): Cell[] {
  const random = mulberry32(20261209);
  const cells: Cell[] = [];
  for (let x = -1; x <= 1; x++) {
    for (let y = -1; y <= 1; y++) {
      for (let z = -1; z <= 1; z++) {
        // Scattered start: mostly upper-left and around, like the reference intro.
        const angle = random() * Math.PI * 2;
        const radius = 4 + random() * 7;
        const scatter = new Vector3(
          Math.cos(angle) * radius - 2.5,
          Math.sin(angle) * radius * 0.6 + 1,
          (random() - 0.5) * 8 - 2,
        );
        const roll = random();
        const glow = roll > 0.86 ? GLOW.frost : roll > 0.74 ? GLOW.bright : roll > 0.32 ? CELL_BLUE : GLOW.deep;
        cells.push({
          home: new Vector3(x, y, z),
          scatter,
          spin: new Quaternion().setFromAxisAngle(
            new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize(),
            random() * Math.PI * 2,
          ),
          delay: random() * 0.45,
          glow,
          drift: random() * Math.PI * 2,
        });
      }
    }
  }
  return cells;
}

/**
 * Scenes a + b + c: glass cubes drift in and assemble into one cube (hero), sit
 * behind the centre card, then the cube enlarges to isometric and hands over to
 * the split cubes (mission).
 */
export function CubeCluster({ palette }: { palette: ScenePalette }) {
  const group = useRef<Group>(null);
  const mesh = useRef<InstancedMesh>(null);
  const cells = useMemo(() => buildCells(), []);
  const { material } = useMemo(() => glowGlass({ base: palette.navy, rim: palette.glow, opacity: 0.999 }), [palette]);
  const start = useRef<number | null>(null);
  const temp = useMemo(() => ({ o: new Object3D(), q: new Quaternion(), identity: new Quaternion() }), []);

  useLayoutEffect(() => {
    const instanced = mesh.current;
    if (!instanced) return;
    cells.forEach((cell, i) => instanced.setColorAt(i, cell.glow));
    if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
  }, [cells]);

  useFrame(({ clock, viewport }) => {
    const g = group.current;
    const instanced = mesh.current;
    if (!g || !instanced) return;
    const s = story.sections;
    const visible = s.mission.pin < 0.27;
    g.visible = visible;
    if (!visible) return;

    const time = clock.elapsedTime;
    start.current ??= time;
    const intro = (time - start.current) / INTRO_SECONDS;

    const hero = s.hero.pin;
    const cards = range(s.cards.view, 0.15, 0.5);
    // Mission: the cluster condenses into one small block, then hands over to SplitCubes.
    const merge = easeInOutCubic(range(s.mission.pin, 0, 0.2));
    const handover = range(s.mission.pin, 0.18, 0.26);

    const gap = lerp(0.16, 0, merge);
    for (let i = 0; i < N; i++) {
      const cell = cells[i]!;
      const t = easeOutCubic(range(intro, cell.delay, cell.delay + 0.55));
      const settle = smooth(t);
      const home = temp.o.position.copy(cell.home).multiplyScalar(1 + gap);
      const bob = (1 - settle) * 0.35;
      home.lerpVectors(cell.scatter, home, settle);
      home.y += Math.sin(time * 0.8 + cell.drift) * bob;
      temp.q.slerpQuaternions(cell.spin, temp.identity, settle);
      temp.o.quaternion.copy(temp.q);
      temp.o.scale.setScalar(lerp(0.55, 1, settle));
      temp.o.updateMatrix();
      instanced.setMatrixAt(i, temp.o.matrix);
    }
    instanced.instanceMatrix.needsUpdate = true;

    const px = story.pointer.x * 0.08;
    const py = story.pointer.y * 0.05;
    // Corner-on view (three faces visible) with a slow sway, as in the reference.
    const sway = Math.sin(time * 0.22) * 0.32 * (1 - merge);
    const fit = fitToAspect(viewport.aspect);
    g.scale.setScalar(lerp(lerp(0.6, 0.5, cards), 0.17, merge) * fit);
    // On portrait screens the cube sits below the hero copy instead of behind it.
    g.position.set(0, lerp(lerp(-0.45 - hero * 0.2, -0.3, cards) - (1 - fit) * 1.6, 0, merge), 0);
    g.rotation.set(lerp(0.5 + py, ISO_X, merge), Math.PI / 4 + sway + px * (1 - merge), 0);
    material.opacity = 0.999 * (1 - handover);
  });

  return (
    <group ref={group}>
      <instancedMesh ref={mesh} args={[roundedCube(), material, N]} frustumCulled={false} />
    </group>
  );
}

/** The row after the split (reference: one huge cube at the left edge, then smaller ones). */
const SPLIT = [
  { x: -4.0, scale: 3.1, glow: new Color(0.02, 0.12, 0.7) },
  { x: 0.45, scale: 2.2, glow: new Color(0.05, 0.25, 1.0) },
  { x: 3.15, scale: 1.05, glow: new Color(0.15, 0.65, 1.3) },
  { x: 4.75, scale: 0.66, glow: new Color(0.08, 0.35, 1.2) },
];
const GROW_GLOW = new Color(0.03, 0.38, 1.0);

/** Narrow (portrait) viewports see less width at the same vertical FOV: shrink to fit. */
export function fitToAspect(aspect: number): number {
  return Math.min(1, Math.max(0.55, aspect / 1.1));
}

/**
 * Scene c, second half: one translucent blue cube grows to fill the view, then
 * splits into a row of smaller cubes under the mission text.
 */
export function SplitCubes({ palette }: { palette: ScenePalette }) {
  const group = useRef<Group>(null);
  const { material } = useMemo(
    () => glowGlass({ base: palette.blue, rim: palette.glow, rimStrength: 1.2, roughness: 0.1, opacity: 0.88 }),
    [palette],
  );
  const mesh = useRef<InstancedMesh>(null);
  const o = useMemo(() => new Object3D(), []);
  const color = useMemo(() => new Color(), []);

  useLayoutEffect(() => {
    const instanced = mesh.current;
    if (!instanced) return;
    SPLIT.forEach((cube, i) => instanced.setColorAt(i, cube.glow));
    if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
  }, []);

  useFrame(({ clock, viewport }) => {
    const g = group.current;
    const instanced = mesh.current;
    if (!g || !instanced) return;
    g.scale.setScalar(fitToAspect(viewport.aspect));
    const s = story.sections;
    const pin = s.mission.pin;
    const appear = range(pin, 0.18, 0.26);
    const grow = easeInOutCubic(range(pin, 0.26, 0.45));
    const split = easeInOutCubic(range(pin, 0.45, 0.8));
    const leave = range(s.warp.view, 0.05, 0.3);
    const visible = appear > 0 && leave < 1;
    g.visible = visible;
    if (!visible) return;
    material.opacity = 0.88 * appear * (1 - leave);
    const time = clock.elapsedTime;
    const first = SPLIT[0]!;
    const leadX = lerp(0, first.x, split);
    SPLIT.forEach((cube, i) => {
      if (i === 0) {
        o.position.set(leadX + leave * 3, 0, 0);
        o.scale.setScalar(lerp(lerp(0.56, 3.4, grow), cube.scale, split));
      } else {
        // The others bud off the big cube, staggered, and slide into the row.
        const t = easeInOutCubic(range(pin, 0.47 + i * 0.04, 0.8));
        o.position.set(lerp(leadX, cube.x, t) + leave * 3, Math.sin(time * 0.6 + i) * 0.04 * t, -0.4 * i * t);
        o.scale.setScalar(Math.max(cube.scale * t, 0.0001));
      }
      o.rotation.set(ISO_X, Math.PI / 4 + time * 0.04 * split, 0);
      o.updateMatrix();
      instanced.setMatrixAt(i, o.matrix);
    });
    instanced.instanceMatrix.needsUpdate = true;
    // The lone growing cube glows cyan; it settles to deep blue as it splits.
    instanced.setColorAt(0, color.copy(GROW_GLOW).lerp(first.glow, split));
    if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
  });

  return (
    <group ref={group}>
      <instancedMesh ref={mesh} args={[roundedCube(), material, SPLIT.length]} frustumCulled={false} />
    </group>
  );
}
