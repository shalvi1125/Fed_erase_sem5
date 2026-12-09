"use client";

import { Environment, Lightformer } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, ToneMapping, Vignette } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  type Group,
  type InstancedMesh,
  Line,
  LineBasicMaterial,
  type Mesh,
  type MeshBasicMaterial,
  Object3D,
  Vector3,
} from "three";

import { glowGlass, roundedCube } from "@/components/landing/scene/materials";
import { GRID_SIDE, type Layout, type SceneInputs, shortLabel } from "@/lib/theater/derive";
import { scenePalette } from "@/lib/tokens";

const SPACING = 0.56;
const CUBE = 0.44;
const RING = 5.8;
/** Half-width of everything that must stay in frame (hospitals plus their labels). */
const FRAME_HALF_WIDTH = 7.6;
const HALF = ((GRID_SIDE - 1) * SPACING) / 2;
const PULSE_SECONDS = 1.6;
const SCAN_SECONDS = 1.8;

/** Hospitals sit on an arc behind and beside the grid: left, back, right for three. */
function hospitalPosition(i: number, n: number): Vector3 {
  const angle = n <= 1 ? Math.PI / 2 : Math.PI * (1 - i / (n - 1));
  return new Vector3(Math.cos(angle) * RING, 0, -Math.sin(angle) * (RING - 0.8) + 0.6);
}

function cellPosition(index: number): Vector3 {
  const row = Math.floor(index / GRID_SIDE);
  const col = index % GRID_SIDE;
  return new Vector3(col * SPACING - HALF, 0, row * SPACING - HALF);
}

/** Seconds since `key` last changed (Infinity before the first change). Read inside useFrame. */
function useKeyClock() {
  const state = useRef<{ key: string | null; start: number }>({ key: null, start: -Infinity });
  return (key: string | null, now: number) => {
    if (key !== state.current.key) state.current = { key, start: key === null ? -Infinity : now };
    return now - state.current.start;
  };
}

interface Props {
  layout: Layout;
  colors: string[];
  scene: SceneInputs;
  /** Round picked on the scrubber: its cubes glow hot, the target's other cubes dim. */
  round: number | null;
}

/** The global model: one glass cube per 1% of measured influence, coloured by hospital. */
function ModelGrid({ layout, colors, scene, round }: Props) {
  const palette = useMemo(() => scenePalette(), []);
  const mesh = useRef<InstancedMesh>(null);
  const sweep = useRef<Mesh>(null);
  const { material } = useMemo(() => glowGlass({ base: palette.navy, rim: palette.glow, rimStrength: 0.55, envIntensity: 0.35 }), [palette]);
  const series = useMemo(() => colors.map((c) => new Color(c)), [colors]);
  const homes = useMemo(() => layout.cells.map((cell) => cellPosition(cell.index)), [layout]);
  const hospitals = useMemo(() => layout.participants.map((_, i) => hospitalPosition(i, layout.participants.length)), [layout]);
  // Per-cube animated presence (1 = in the model, 0 = dissolved) and glow.
  const presence = useRef<number[]>([]);
  const glow = useRef<number[]>([]);
  const o = useMemo(() => new Object3D(), []);
  const color = useMemo(() => new Color(), []);
  const scanClock = useKeyClock();
  const pulseClock = useKeyClock();

  useFrame(({ clock }, delta) => {
    const instanced = mesh.current;
    if (!instanced) return;
    const now = clock.elapsedTime;
    const step = Math.min(delta, 0.05);
    const scanAge = scanClock(scene.scan?.key ?? null, now);
    const scanZ = scanAge < SCAN_SECONDS ? -HALF - 0.6 + (scanAge / SCAN_SECONDS) * (2 * HALF + 1.2) : null;
    const pulseAge = pulseClock(scene.pulse?.key ?? null, now);
    const pulse = scene.pulse && pulseAge < PULSE_SECONDS ? 1 - pulseAge / PULSE_SECONDS : 0;
    const flowing = scene.pulse?.flow ? new Set(scene.pulse.owners) : null;
    const tone = scene.model.kind === "rejected" ? 0.7 : scene.model.kind === "promoted" ? 1.25 : 1;

    layout.cells.forEach((cell, i) => {
      const gone = cell.target && cell.removalOrder < scene.dissolved;
      const p = presence.current[i] ?? 1;
      const next = p + ((gone ? 0 : 1) - p) * Math.min(1, step * 2.2);
      presence.current[i] = next;
      const home = homes[i] ?? new Vector3();
      const away = 1 - next;
      const toward = hospitals[cell.owner] ?? home;
      o.position.set(
        home.x + (toward.x - home.x) * away * 0.35,
        home.y + away * 2.6 + Math.sin(now * 2 + i) * 0.04 * away,
        home.z + (toward.z - home.z) * away * 0.35,
      );
      o.rotation.set(away * 1.8, away * 2.4, 0);
      o.scale.setScalar(Math.max(0.0001, CUBE * Math.pow(next, 0.7)));
      o.updateMatrix();
      instanced.setMatrixAt(i, o.matrix);

      let level = cell.target ? (scene.lit ? 1.7 : 0.6) : 0.5;
      if (round !== null && cell.target) level = cell.round === round ? 3.2 : 0.35;
      if (flowing?.has(cell.owner)) level += pulse * 0.9;
      if (scanZ !== null && Math.abs(home.z - scanZ) < 0.35) level += 1.4;
      level *= tone;
      const g = glow.current[i] ?? level;
      const shown = g + (level - g) * Math.min(1, step * 6);
      glow.current[i] = shown;
      color.copy(series[cell.owner % series.length] ?? series[0] ?? color).multiplyScalar(shown * (0.35 + 0.65 * next));
      instanced.setColorAt(i, color);
    });
    instanced.instanceMatrix.needsUpdate = true;
    if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;

    const bar = sweep.current;
    if (bar) {
      bar.visible = scanZ !== null;
      if (scanZ !== null) {
        bar.position.z = scanZ;
        const m = bar.material as MeshBasicMaterial;
        m.color.set(scene.scan?.passed ? "#5cf2b5" : "#ff6b86");
        m.opacity = 0.75 * Math.sin(Math.PI * Math.min(1, scanAge / SCAN_SECONDS));
      }
    }
  });

  return (
    <group>
      <instancedMesh ref={mesh} args={[roundedCube(), material, layout.cells.length]} frustumCulled={false} />
      <mesh ref={sweep} position={[0, 0.3, 0]} visible={false}>
        <boxGeometry args={[2 * HALF + 1.2, 0.04, 0.12]} />
        <meshBasicMaterial transparent blending={AdditiveBlending} depthWrite={false} toneMapped={false} />
      </mesh>
    </group>
  );
}

/** A hospital: a small block of cubes in its colour, a label, and a feed line to the model. */
function Hospital({ index, layout, color, scene }: { index: number; layout: Layout; color: string; scene: SceneInputs }) {
  const group = useRef<Group>(null);
  const blocksMesh = useRef<InstancedMesh>(null);
  const packet = useRef<Mesh>(null);
  const palette = useMemo(() => scenePalette(), []);
  const { material } = useMemo(() => glowGlass({ base: palette.navy, rim: palette.glow, rimStrength: 0.7, envIntensity: 0.4 }), [palette]);
  const position = useMemo(() => hospitalPosition(index, layout.participants.length), [index, layout]);
  const participant = layout.participants[index];
  const tint = useMemo(() => new Color(color), [color]);
  const blocks = useMemo(() => [-1, 1].flatMap((x) => [-1, 1].flatMap((z) => [0, 1].map((y) => new Vector3(x * 0.3, y * 0.6, z * 0.3)))), []);
  const o = useMemo(() => new Object3D(), []);
  const glowColor = useMemo(() => new Color(), []);
  const curve = useMemo(() => {
    const end = new Vector3(Math.sign(position.x) * (HALF + 0.3), 0.2, Math.abs(position.x) < 0.5 ? -HALF - 0.3 : position.z * 0.25);
    const mid = position.clone().add(end).multiplyScalar(0.5).setY(1.6);
    return { start: position.clone().setY(0.4), mid, end };
  }, [position]);
  const pulseClock = useKeyClock();
  const mine = scene.pulse?.owners.includes(index) ?? false;

  useFrame(({ clock }) => {
    const g = group.current;
    if (!g) return;
    const age = pulseClock(mine ? (scene.pulse?.key ?? null) : null, clock.elapsedTime);
    const pulse = mine && age < PULSE_SECONDS ? 1 - age / PULSE_SECONDS : 0;
    g.scale.setScalar(1 + 0.22 * Math.sin(Math.PI * pulse) * pulse);
    const instanced = blocksMesh.current;
    if (instanced) {
      // The glass material glows only through instance colours.
      glowColor.copy(tint).multiplyScalar(0.9 + 2.6 * pulse);
      blocks.forEach((b, k) => {
        o.position.copy(b);
        o.scale.setScalar(0.52);
        o.updateMatrix();
        instanced.setMatrixAt(k, o.matrix);
        instanced.setColorAt(k, glowColor);
      });
      instanced.instanceMatrix.needsUpdate = true;
      if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
    }
    const p = packet.current;
    if (p) {
      const u = Math.min(1, age / PULSE_SECONDS);
      p.visible = mine && (scene.pulse?.flow ?? false) && age < PULSE_SECONDS;
      const a = curve.start;
      const b = curve.mid;
      const c = curve.end;
      p.position.set(
        (1 - u) * (1 - u) * a.x + 2 * (1 - u) * u * b.x + u * u * c.x,
        (1 - u) * (1 - u) * a.y + 2 * (1 - u) * u * b.y + u * u * c.y,
        (1 - u) * (1 - u) * a.z + 2 * (1 - u) * u * b.z + u * u * c.z,
      );
    }
  });

  const feed = useMemo(() => {
    const out: number[] = [];
    for (let k = 0; k <= 24; k += 1) {
      const u = k / 24;
      const { start: a, mid: b, end: c } = curve;
      out.push(
        (1 - u) * (1 - u) * a.x + 2 * (1 - u) * u * b.x + u * u * c.x,
        (1 - u) * (1 - u) * a.y + 2 * (1 - u) * u * b.y + u * u * c.y,
        (1 - u) * (1 - u) * a.z + 2 * (1 - u) * u * b.z + u * u * c.z,
      );
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(out, 3));
    return new Line(geometry, new LineBasicMaterial({ color, transparent: true, opacity: 0.28 }));
  }, [curve, color]);

  if (!participant) return null;
  return (
    <group>
      <group ref={group} position={position}>
        <instancedMesh ref={blocksMesh} args={[roundedCube(), material, blocks.length]} frustumCulled={false} />
      </group>
      <primitive object={feed} />
      <mesh ref={packet} visible={false}>
        <sphereGeometry args={[0.11, 16, 16]} />
        <meshBasicMaterial color={color} toneMapped={false} />
      </mesh>
    </group>
  );
}

/**
 * Places the hospitals' DOM labels over their clusters: projects each anchor with
 * the camera every frame and moves the label element (outside React rendering).
 */
function LabelProjector({ count, labels }: { count: number; labels: RefObject<(HTMLElement | null)[]> }) {
  const anchors = useMemo(() => Array.from({ length: count }, (_, i) => hospitalPosition(i, count).setY(1.35)), [count]);
  const v = useMemo(() => new Vector3(), []);
  useFrame(({ camera, size }) => {
    anchors.forEach((anchor, i) => {
      const el = labels.current[i];
      if (!el) return;
      v.copy(anchor).project(camera);
      const x = (v.x * 0.5 + 0.5) * size.width;
      const y = (-v.y * 0.5 + 0.5) * size.height;
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      el.style.visibility = v.z < 1 ? "visible" : "hidden";
    });
  });
  return null;
}

/** Keep the whole federation in frame at any canvas aspect ratio. */
function Fit() {
  const { camera, size } = useThree();
  useEffect(() => {
    const aspect = size.width / Math.max(1, size.height);
    const fov = "fov" in camera ? (camera.fov as number) : 36;
    const tanHalf = Math.tan(((fov / 2) * Math.PI) / 180);
    const distance = Math.max(FRAME_HALF_WIDTH / (tanHalf * aspect), 7.2 / tanHalf);
    const direction = new Vector3(0, 0.62, 0.78).normalize();
    camera.position.copy(direction.multiplyScalar(distance));
    camera.lookAt(0, -0.2, -1);
    camera.updateProjectionMatrix();
  }, [camera, size]);
  return null;
}

function ReadySignal({ onReady }: { onReady: () => void }) {
  const frames = useRef(0);
  useFrame(() => {
    frames.current += 1;
    if (frames.current === 3) onReady();
  });
  return null;
}

/**
 * The Theater's WebGL view (lazy-loaded). It renders `scene`, which is a pure
 * function of the real event stream; it only animates between those states.
 */
export default function TheaterScene({ layout, colors, scene, round, onReady }: Props & { onReady: () => void }) {
  const palette = useMemo(() => scenePalette(), []);
  const labels = useRef<(HTMLElement | null)[]>([]);
  return (
    <div className="relative h-full w-full">
      <Canvas
        dpr={[1, 1.75]}
        gl={{ antialias: false, alpha: true, stencil: false, powerPreference: "high-performance", preserveDrawingBuffer: true }}
        camera={{ position: [0, 8.2, 11.2], fov: 36, near: 0.1, far: 80 }}
        onCreated={({ gl }) => {
          gl.toneMapping = ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.05;
        }}
        aria-hidden
      >
        <Fit />
        <ambientLight intensity={0.35} color={palette.glow} />
        <directionalLight position={[4, 8, 5]} intensity={1.1} color={palette.core} />
        <Environment resolution={128} frames={1}>
          <Lightformer form="rect" intensity={2.2} color={palette.glow} position={[0, 5, -6]} scale={[12, 2, 1]} />
          <Lightformer form="ring" intensity={2.4} color={palette.core} position={[4, 4, 5]} scale={2} />
        </Environment>
        <ModelGrid layout={layout} colors={colors} scene={scene} round={round} />
        {layout.participants.map((p, i) => (
          <Hospital key={p.key} index={i} layout={layout} color={colors[i % colors.length] ?? "#4f8bff"} scene={scene} />
        ))}
        <EffectComposer multisampling={0} enableNormalPass={false}>
          <Bloom mipmapBlur intensity={0.9} luminanceThreshold={0.62} luminanceSmoothing={0.25} radius={0.7} />
          <Vignette eskil={false} offset={0.3} darkness={0.5} />
          <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
        </EffectComposer>
        <LabelProjector count={layout.participants.length} labels={labels} />
        <ReadySignal onReady={onReady} />
      </Canvas>
      {layout.participants.map((participant, i) => (
        <div
          key={participant.key}
          ref={(el) => {
            labels.current[i] = el;
          }}
          data-scene-label={participant.key}
          className="pointer-events-none absolute top-0 left-0 text-center whitespace-nowrap select-none"
          style={{ visibility: "hidden" }}
        >
          <p className="text-[12px] text-text">{shortLabel(participant.label)}</p>
          <p className="text-[11px] text-text-muted">
            {(participant.influence_share * 100).toFixed(1)}% · {participant.cells} cubes
            {participant.is_target ? " · withdrawing" : ""}
          </p>
        </div>
      ))}
    </div>
  );
}
