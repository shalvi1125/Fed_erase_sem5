"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import { Color, type Mesh, ShaderMaterial } from "three";

import type { ScenePalette } from "@/lib/tokens";

import { range, story } from "../story";

const FRAGMENT = `
  varying vec2 vUv;
  uniform float uTime; uniform float uProgress; uniform float uOpacity; uniform vec2 uRes;
  uniform vec3 uIndigo; uniform vec3 uBlue; uniform vec3 uPale; uniform vec3 uCore;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  void main() {
    float cell = max(uRes.y / 15.0, 22.0);
    vec2 frag = vUv * uRes;
    vec2 id = floor(frag / cell);
    vec2 f = fract(frag / cell);
    float h = hash(id);
    float h2 = hash(id + 17.0);
    // Sparse bright tiles on indigo -> a dense pale mosaic.
    float density = mix(0.035, 0.97, smoothstep(0.12, 0.8, uProgress));
    float lit = step(h, density);
    float flicker = 0.78 + 0.22 * sin(uTime * (0.5 + h2 * 1.7) + h * 6.2831);
    float gap = smoothstep(0.0, 0.07, f.x) * smoothstep(0.0, 0.07, f.y) * smoothstep(0.0, 0.07, 1.0 - f.x) * smoothstep(0.0, 0.07, 1.0 - f.y);
    float dense = smoothstep(0.3, 0.85, uProgress);
    vec3 base = mix(uIndigo * (0.55 + 0.5 * h2), uBlue * (0.45 + 0.4 * h2), dense);
    vec3 tile = mix(uCore * 1.6, mix(uPale, uCore, h2) * (0.75 + 0.35 * h2), dense);
    vec3 col = mix(base, tile * flicker, lit);
    col *= mix(0.55, 1.0, gap);
    // A darker band keeps the statement and principles readable on the pale mosaic.
    float band = (1.0 - smoothstep(0.08, 0.4, abs(vUv.y - 0.5))) * dense;
    col *= 1.0 - band * 0.62;
    gl_FragColor = vec4(col, uOpacity);
    #include <colorspace_fragment>
  }`;

/** Scene f: mosaic tiles that fill in as the section arrives, behind the honesty statement. */
export function Mosaic({ palette }: { palette: ScenePalette }) {
  const { size } = useThree();
  const mesh = useRef<Mesh>(null);
  const material = useMemo(
    () =>
      new ShaderMaterial({
        transparent: true,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        uniforms: {
          uTime: { value: 0 },
          uProgress: { value: 0 },
          uOpacity: { value: 0 },
          uRes: { value: [1, 1] },
          uIndigo: { value: new Color(palette.indigo) },
          uBlue: { value: new Color(palette.blue) },
          uPale: { value: new Color("#9fb4ff") },
          uCore: { value: new Color(palette.core) },
        },
        vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
        fragmentShader: FRAGMENT,
      }),
    [palette],
  );

  useFrame(({ clock }) => {
    const s = story.sections;
    const opacity = range(s.honesty.view, 0.08, 0.2) * (1 - range(s.access.view, 0.05, 0.25));
    if (mesh.current) mesh.current.visible = opacity > 0.001;
    const u = material.uniforms;
    u.uTime!.value = clock.elapsedTime;
    // Sparse -> dense while the section arrives; the text appears once it is full.
    u.uProgress!.value = range(s.honesty.view, 0.1, 0.3);
    u.uOpacity!.value = opacity;
    u.uRes!.value = [size.width, size.height];
  });

  return (
    <mesh ref={mesh} frustumCulled={false} renderOrder={15} material={material}>
      <planeGeometry args={[2, 2]} />
    </mesh>
  );
}
