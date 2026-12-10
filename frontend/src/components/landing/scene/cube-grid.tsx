"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import { Color, type Group, type InstancedMesh, Object3D } from "three";

import type { ScenePalette } from "@/lib/tokens";

import { easeOutCubic, lerp, mulberry32, range, story } from "../story";
import { GLOW, glowGlass, roundedCube } from "./materials";

/** Most grid cubes: saturated deep blue (the shared GLOW.blue blooms too pale from above). */
const GRID_BLUE = new Color(0.025, 0.12, 0.55);

interface Tile {
  x: number;
  z: number;
  ring: number;
  height: number;
  base: Color;
}

/**
 * Scene e (decorative): an isometric field of glass cubes around one white-hot
 * centre cube. A light wave travels inward, a visual metaphor for updates being
 * aggregated into the global model. It shows no data.
 */
export function CubeGrid({ palette, lite }: { palette: ScenePalette; lite: boolean }) {
  const size = lite ? 9 : 13;
  const half = (size - 1) / 2;
  const group = useRef<Group>(null);
  const mesh = useRef<InstancedMesh>(null);
  const { material } = useMemo(() => glowGlass({ base: palette.navy, rim: palette.glow, rimStrength: 0.9, envIntensity: 0.06 }), [palette]);
  const tiles = useMemo<Tile[]>(() => {
    const random = mulberry32(404);
    const list: Tile[] = [];
    for (let i = 0; i < size; i++) {
      for (let j = 0; j < size; j++) {
        const x = i - half;
        const z = j - half;
        const ring = Math.max(Math.abs(x), Math.abs(z));
        const roll = random();
        const base = ring === 0 ? GLOW.hot : roll > 0.94 ? GLOW.frost : roll > 0.86 ? GLOW.bright : roll > 0.3 ? GRID_BLUE : GLOW.deep;
        // The first ring sits a little lower so the centre cube stands out.
        const height = ring === 0 ? 0.25 : ring === 1 ? -0.35 : (random() - 0.5) * 0.3;
        list.push({ x, z, ring, height, base });
      }
    }
    return list;
  }, [size, half]);
  const o = useMemo(() => new Object3D(), []);
  const color = useMemo(() => new Color(), []);

  useFrame(({ clock }) => {
    const g = group.current;
    const instanced = mesh.current;
    if (!g || !instanced) return;
    const s = story.sections;
    const enter = s.grid.view;
    const leave = range(s.honesty.view, 0.05, 0.3);
    const visible = enter > 0.02 && leave < 1;
    g.visible = visible;
    if (!visible) return;

    const time = clock.elapsedTime;
    const wave = (1 - ((time * 0.35) % 1)) * (half + 1.5); // inward
    tiles.forEach((tile, i) => {
      const rise = easeOutCubic(range(enter, 0.06 + tile.ring * 0.012, 0.25 + tile.ring * 0.012));
      o.position.set(tile.x * 1.06, lerp(-7, tile.height, rise) - leave * (2 + tile.ring * 0.4), tile.z * 1.06);
      o.rotation.set(0, 0, 0);
      o.scale.setScalar(tile.ring === 0 ? 1.08 : 1);
      o.updateMatrix();
      instanced.setMatrixAt(i, o.matrix);
      const pulse = tile.ring === 0 ? 1 + 0.18 * Math.sin(time * 2.2) : 1 + 0.8 * Math.exp(-((tile.ring - wave) ** 2) * 1.5);
      color.copy(tile.base).multiplyScalar(pulse);
      instanced.setColorAt(i, color);
    });
    instanced.instanceMatrix.needsUpdate = true;
    if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;

    const pin = s.grid.pin;
    g.rotation.set(0.62 + story.pointer.y * 0.03, Math.PI / 4 + pin * 0.35 + story.pointer.x * 0.05, 0);
    g.position.set(0, lerp(-0.35, 0.1, pin), 0);
    g.scale.setScalar(lite ? 0.6 : lerp(0.78, 0.9, pin));
  });

  return (
    <group ref={group}>
      <instancedMesh ref={mesh} args={[roundedCube(), material, tiles.length]} frustumCulled={false} />
    </group>
  );
}
