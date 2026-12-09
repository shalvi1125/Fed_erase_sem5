"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo } from "react";
import { Color, ShaderMaterial } from "three";

import type { ScenePalette } from "@/lib/tokens";

import { lerp, range, story } from "../story";

/** Full-screen navy glow field behind everything (reference background). */
export function Backdrop({ palette }: { palette: ScenePalette }) {
  const material = useMemo(
    () =>
      new ShaderMaterial({
        depthTest: false,
        depthWrite: false,
        uniforms: {
          uInk: { value: new Color(palette.ink) },
          uGlow: { value: new Color(palette.navy) },
          uStrength: { value: 1 },
          uCenterY: { value: 0.58 },
        },
        vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.999, 1.0); }",
        fragmentShader: `
          varying vec2 vUv;
          uniform vec3 uInk; uniform vec3 uGlow; uniform float uStrength; uniform float uCenterY;
          float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
          void main(){
            vec2 p = vUv - vec2(0.5, uCenterY);
            p.x *= 1.6;
            float glow = exp(-dot(p, p) * 3.2) * uStrength;
            vec3 col = mix(uInk, uGlow * 1.25, clamp(glow, 0.0, 1.0));
            col += (hash(gl_FragCoord.xy) - 0.5) / 255.0; // de-banding dither
            gl_FragColor = vec4(col, 1.0);
            #include <colorspace_fragment>
          }`,
      }),
    [palette],
  );

  useFrame(() => {
    const s = story.sections;
    // Bright in the hero and grid, dark in the warp tunnel and behind the footer.
    let strength = 1;
    strength = lerp(strength, 0.55, range(s.mission.view, 0.3, 0.7));
    strength = lerp(strength, 0.08, range(s.warp.view, 0.2, 0.45));
    strength = lerp(strength, 0.6, range(s.how.view, 0.2, 0.5));
    strength = lerp(strength, 1.1, range(s.grid.view, 0.1, 0.4));
    strength = lerp(strength, 0.55, range(s.honesty.view, 0.1, 0.4));
    strength = lerp(strength, 0.75, range(s.access.view, 0.05, 0.3));
    material.uniforms.uStrength!.value = strength;
  });

  return (
    <mesh frustumCulled={false} renderOrder={-10} material={material}>
      <planeGeometry args={[2, 2]} />
    </mesh>
  );
}
