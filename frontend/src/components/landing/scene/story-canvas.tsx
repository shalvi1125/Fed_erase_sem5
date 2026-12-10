"use client";

import { Environment, Lightformer } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { Bloom, EffectComposer, ToneMapping, Vignette } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import { Suspense, useMemo, useRef } from "react";
import { ACESFilmicToneMapping } from "three";

import { scenePalette } from "@/lib/tokens";

import { lerp, story } from "../story";
import { Backdrop } from "./backdrop";
import { CubeCluster, SplitCubes } from "./cube-cluster";
import { CubeGrid } from "./cube-grid";
import { Globe } from "./globe";
import { Mosaic } from "./mosaic";
import { Warp } from "./warp";

/** Gentle pointer parallax on the camera. */
function Rig() {
  useFrame(({ camera }) => {
    camera.position.x = lerp(camera.position.x, story.pointer.x * 0.25, 0.04);
    camera.position.y = lerp(camera.position.y, -story.pointer.y * 0.15, 0.04);
    camera.lookAt(0, 0, 0);
  });
  return null;
}

/** Tell the page once real frames are on screen, so the canvas can fade in. */
function ReadySignal({ onReady }: { onReady: () => void }) {
  const frames = useRef(0);
  useFrame(() => {
    frames.current += 1;
    if (frames.current === 3) onReady();
  });
  return null;
}

/**
 * The landing page's single WebGL canvas (lazy-loaded). Every scene reads scroll
 * progress from `story`; `lite` (phones) drops post-processing and instance counts.
 * `onReady`: first frames are on screen. `onIntro`: the hero cube has assembled.
 */
export default function StoryCanvas({ lite, onReady, onIntro }: { lite: boolean; onReady: () => void; onIntro: () => void }) {
  const palette = useMemo(() => scenePalette(), []);
  return (
    <Canvas
      dpr={lite ? [1, 1.25] : [1, 1.75]}
      gl={{ antialias: lite, alpha: false, stencil: false, powerPreference: "high-performance" }}
      camera={{ position: [0, 0, 10], fov: 35, near: 0.1, far: 140 }}
      onCreated={({ gl }) => {
        gl.toneMapping = ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.05;
      }}
      aria-hidden
    >
      <Suspense fallback={null}>
        <Rig />
        <ambientLight intensity={0.35} color={palette.glow} />
        <directionalLight position={[4, 6, 5]} intensity={1.3} color={palette.core} />
        <pointLight position={[-5, -3, 3]} intensity={40} distance={22} color={palette.electric} />
        <Environment resolution={lite ? 64 : 256} frames={1}>
          <Lightformer form="rect" intensity={2.4} color={palette.glow} position={[0, 4, -6]} scale={[12, 2, 1]} />
          <Lightformer
            form="rect"
            intensity={1.6}
            color={palette.bright}
            position={[-6, 0, 1]}
            rotation={[0, Math.PI / 2, 0]}
            scale={[10, 3, 1]}
          />
          <Lightformer form="ring" intensity={3} color={palette.core} position={[4, 3, 5]} scale={2.2} />
        </Environment>
        <Backdrop palette={palette} />
        <CubeCluster palette={palette} onIntro={onIntro} />
        <SplitCubes palette={palette} />
        <Warp palette={palette} lite={lite} />
        <CubeGrid palette={palette} lite={lite} />
        <Mosaic palette={palette} />
        <Globe palette={palette} lite={lite} />
        {lite ? null : (
          <EffectComposer multisampling={0} enableNormalPass={false}>
            <Bloom mipmapBlur intensity={1.05} luminanceThreshold={0.6} luminanceSmoothing={0.25} radius={0.72} />
            <Vignette eskil={false} offset={0.28} darkness={0.6} />
            <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
          </EffectComposer>
        )}
        <ReadySignal onReady={onReady} />
      </Suspense>
    </Canvas>
  );
}
