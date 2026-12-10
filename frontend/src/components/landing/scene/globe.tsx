"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import { AdditiveBlending, BackSide, BufferAttribute, BufferGeometry, Color, type Group, ShaderMaterial } from "three";

import type { ScenePalette } from "@/lib/tokens";

import { easeInOutCubic, easeOutCubic, lerp, range, story } from "../story";

/** Smooth 3D value noise -> pseudo-continents. Decorative: not real geography. */
function makeNoise(seed: number) {
  const hash = (x: number, y: number, z: number) => {
    const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + seed) * 43758.5453;
    return s - Math.floor(s);
  };
  const fade = (t: number) => t * t * (3 - 2 * t);
  const noise = (x: number, y: number, z: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = fade(x - xi), yf = fade(y - yi), zf = fade(z - zi);
    let total = 0;
    for (let dx = 0; dx <= 1; dx++)
      for (let dy = 0; dy <= 1; dy++)
        for (let dz = 0; dz <= 1; dz++) {
          const w = (dx ? xf : 1 - xf) * (dy ? yf : 1 - yf) * (dz ? zf : 1 - zf);
          total += w * hash(xi + dx, yi + dy, zi + dz);
        }
    return total;
  };
  return (x: number, y: number, z: number) => noise(x, y, z) * 0.6 + noise(x * 2.1, y * 2.1, z * 2.1) * 0.4;
}

const POINT_VERTEX = `
  attribute float aLand;
  uniform float uSize; uniform float uPixelRatio;
  varying float vLand; varying float vFacing;
  void main() {
    vLand = aLand;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vFacing = dot(normalize(normalMatrix * position), vec3(0.0, 0.0, 1.0));
    gl_PointSize = uSize * uPixelRatio * mix(0.9, 1.7, aLand) * (10.0 / -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;

const POINT_FRAGMENT = `
  uniform vec3 uDot; uniform vec3 uLand; uniform float uOpacity;
  varying float vLand; varying float vFacing;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float alpha = smoothstep(0.5, 0.15, d) * smoothstep(-0.15, 0.35, vFacing) * uOpacity;
    vec3 col = mix(uDot * 0.7, uLand * 1.6, vLand);
    gl_FragColor = vec4(col, alpha * mix(0.45, 1.0, vLand));
    #include <colorspace_fragment>
  }`;

const RIM_FRAGMENT = `
  uniform vec3 uRim; uniform vec3 uTop; uniform float uOpacity;
  varying vec3 vNormal; varying vec3 vView;
  void main() {
    float fres = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.6);
    vec3 col = mix(uRim, uTop, smoothstep(0.35, 0.95, normalize(vNormal).y));
    gl_FragColor = vec4(col * fres * 2.2 * uOpacity, 1.0);
    #include <colorspace_fragment>
  }`;

const RIM_VERTEX = `
  varying vec3 vNormal; varying vec3 vView;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalMatrix * normal;
    vView = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }`;

/** Scene g: dotted globe with a glowing rim behind the request-access form. */
export function Globe({ palette, lite }: { palette: ScenePalette; lite: boolean }) {
  const group = useRef<Group>(null);
  const spin = useRef<Group>(null);
  const geometry = useMemo(() => {
    const count = lite ? 2600 : 7200;
    const noise = makeNoise(3);
    const positions = new Float32Array(count * 3);
    const land = new Float32Array(count);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < count; i++) {
      const y = 1 - (i / (count - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const theta = golden * i;
      const x = Math.cos(theta) * r;
      const z = Math.sin(theta) * r;
      positions.set([x, y, z], i * 3);
      land[i] = noise(x * 1.8 + 5, y * 1.8, z * 1.8) > 0.56 ? 1 : 0;
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(positions, 3));
    g.setAttribute("aLand", new BufferAttribute(land, 1));
    return g;
  }, [lite]);

  const pointMaterial = useMemo(
    () =>
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uSize: { value: lite ? 2.2 : 2.6 },
          uPixelRatio: { value: 1 },
          uDot: { value: new Color(palette.glow) },
          uLand: { value: new Color(palette.core) },
          uOpacity: { value: 1 },
        },
        vertexShader: POINT_VERTEX,
        fragmentShader: POINT_FRAGMENT,
      }),
    [palette, lite],
  );
  const rimMaterial = useMemo(
    () =>
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        side: BackSide,
        toneMapped: false,
        uniforms: {
          uRim: { value: new Color(palette.glow) },
          uTop: { value: new Color("#8a6bff") },
          uOpacity: { value: 1 },
        },
        vertexShader: RIM_VERTEX,
        fragmentShader: RIM_FRAGMENT,
      }),
    [palette],
  );

  useFrame(({ clock, gl }) => {
    const g = group.current;
    if (!g) return;
    const s = story.sections.access;
    const visible = s.view > 0.02;
    g.visible = visible;
    if (!visible) return;
    const enter = easeOutCubic(range(s.view, 0.02, 0.3));
    const formPhase = easeInOutCubic(range(s.pin, 0.3, 0.42));
    g.scale.setScalar(lerp(1.4, 2.35, enter));
    g.position.set(0, lerp(-1.2, 0, enter), 0);
    if (spin.current) spin.current.rotation.y = clock.elapsedTime * 0.06;
    pointMaterial.uniforms.uPixelRatio!.value = gl.getPixelRatio();
    pointMaterial.uniforms.uOpacity!.value = enter * lerp(1, 0.32, formPhase);
    rimMaterial.uniforms.uOpacity!.value = enter * lerp(1, 0.7, formPhase);
  });

  return (
    <group ref={group}>
      <group ref={spin} rotation={[0.35, 0, 0.12]}>
        <points geometry={geometry} material={pointMaterial} frustumCulled={false} />
      </group>
      <mesh material={rimMaterial} scale={1.07}>
        <sphereGeometry args={[1, 64, 64]} />
      </mesh>
      <mesh scale={0.985}>
        <sphereGeometry args={[1, 48, 48]} />
        <meshBasicMaterial color={palette.ink} transparent opacity={0.55} depthWrite={false} />
      </mesh>
    </group>
  );
}
