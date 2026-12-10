"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  AdditiveBlending,
  BoxGeometry,
  Color,
  type Group,
  type InstancedMesh,
  MeshBasicMaterial,
  Object3D,
  ShaderMaterial,
} from "three";

import type { ScenePalette } from "@/lib/tokens";

import { easeInOutCubic, easeOutCubic, lerp, mulberry32, range, story } from "../story";
import { GLOW, glowGlass, roundedCube } from "./materials";

const STAR_FRAGMENT = `
  varying vec2 vUv;
  uniform float uTime; uniform float uAspect; uniform float uArc; uniform float uStar;
  uniform float uFlash; uniform float uOpacity;
  uniform vec3 uBlue; uniform vec3 uGlow; uniform vec3 uCore;

  float arcLine(vec2 p, float k, float c, float w) {
    float d = abs(p.y - (k * p.x * p.x + c));
    return exp(-d / w);
  }
  // Astroid: a four-point star with concave sides (value < 1 inside).
  float astroid(vec2 p, float s) {
    vec2 a = abs(p) / max(s, 1e-4);
    return pow(a.x, 0.66) + pow(a.y, 0.66);
  }
  void main() {
    vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0) * 2.0;
    vec3 col = vec3(0.0);

    // Two sweeping light arcs that meet at the centre.
    float fade = smoothstep(0.0, 0.2, uArc) * (1.0 - smoothstep(0.8, 1.0, uArc));
    float c = mix(-1.6, -0.15, uArc);
    float a1 = arcLine(p, 0.42, c, 0.010);
    float a2 = arcLine(vec2(p.x, -p.y), 0.42, c, 0.010);
    float wide = arcLine(p, 0.42, c, 0.12) + arcLine(vec2(p.x, -p.y), 0.42, c, 0.12);
    col += (uGlow * (a1 + a2) * 1.8 + uCore * pow(a1 + a2, 4.0) * 2.0 + uBlue * wide * 0.35) * fade;

    // Layered star: white-hot core, light-blue and deep-blue shells.
    if (uStar > 0.001) {
      // Off-centre (left, slightly low) over a blue wash, as in the reference.
      col += uBlue * 0.4 * smoothstep(0.0, 0.35, uStar) * max(0.0, 1.0 - 0.3 * length(p));
      float ang = 0.38;
      vec2 sp = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * (p - vec2(-0.3 * uAspect, -0.15));
      float s = uStar * 1.5 * (1.0 + 2.5 * uFlash);
      float core = 1.0 - smoothstep(0.9, 1.0, astroid(sp, s));
      float mid = 1.0 - smoothstep(0.86, 1.0, astroid(sp, s * 1.22));
      float outer = 1.0 - smoothstep(0.8, 1.0, astroid(sp, s * 1.5));
      float halo = exp(-length(sp) / max(s * 0.8, 1e-3));
      float twinkle = 0.92 + 0.08 * sin(uTime * 3.0);
      col += uBlue * outer * 0.9 + uGlow * (mid - core) * 1.1 + uCore * core * 2.2 * twinkle + uGlow * halo * 0.35;
    }
    col = mix(col, vec3(0.8, 1.0, 1.1) * 1.25, uFlash * uFlash);
    gl_FragColor = vec4(col * uOpacity, 1.0);
    #include <colorspace_fragment>
  }`;

/** Scene d: light arcs -> four-point star -> white flash -> warp tunnel. */
export function Warp({ palette, lite }: { palette: ScenePalette; lite: boolean }) {
  const { size } = useThree();
  const starMaterial = useMemo(
    () =>
      new ShaderMaterial({
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: AdditiveBlending,
        toneMapped: false,
        uniforms: {
          uTime: { value: 0 },
          uAspect: { value: 1 },
          uArc: { value: 0 },
          uStar: { value: 0 },
          uFlash: { value: 0 },
          uOpacity: { value: 1 },
          uBlue: { value: new Color(palette.electric) },
          uGlow: { value: new Color(palette.glow) },
          uCore: { value: new Color(palette.core) },
        },
        vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
        fragmentShader: STAR_FRAGMENT,
      }),
    [palette],
  );
  const starMesh = useRef<Group>(null);

  // Tunnel streaks.
  const count = lite ? 260 : 900;
  const streaks = useRef<InstancedMesh>(null);
  const streakGeometry = useMemo(() => new BoxGeometry(0.018, 0.018, 1), []);
  const streakMaterial = useMemo(
    () => new MeshBasicMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending, toneMapped: false }),
    [],
  );
  const lanes = useMemo(() => {
    const random = mulberry32(77);
    return Array.from({ length: count }, () => ({
      angle: random() * Math.PI * 2,
      radius: 1.2 + random() ** 0.7 * 9,
      z: -random() * 90,
      speed: 0.6 + random() * 0.8,
      color: random() > 0.7 ? new Color(2.2, 2.4, 2.8) : new Color(palette.bright).multiplyScalar(1.4 + random()),
    }));
  }, [count, palette]);

  // A few glass cubes flying past (reference).
  const flyers = useRef<InstancedMesh>(null);
  const { material: flyerMaterial } = useMemo(() => glowGlass({ base: palette.text, rim: palette.core, rimStrength: 2.5, opacity: 0.999 }), [palette]);
  const flyerLanes = useMemo(() => {
    const random = mulberry32(5);
    return Array.from({ length: 7 }, () => ({ angle: random() * Math.PI * 2, radius: 1.6 + random() * 2.5, z: -random() * 60, spin: random() }));
  }, []);

  const o = useMemo(() => new Object3D(), []);
  const group = useRef<Group>(null);

  useLayoutEffect(() => {
    const instanced = streaks.current;
    if (instanced) {
      lanes.forEach((lane, i) => instanced.setColorAt(i, lane.color));
      if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
    }
    const f = flyers.current;
    if (f) {
      flyerLanes.forEach((_, i) => f.setColorAt(i, GLOW.hot));
      if (f.instanceColor) f.instanceColor.needsUpdate = true;
    }
  }, [lanes, flyerLanes]);

  useFrame(({ clock }, delta) => {
    const s = story.sections;
    const pin = s.warp.pin;
    const visible = s.warp.view > 0.02 && s.how.view < 0.3;
    if (group.current) group.current.visible = visible;
    if (!visible) return;

    const u = starMaterial.uniforms;
    u.uTime!.value = clock.elapsedTime;
    u.uAspect!.value = size.width / Math.max(size.height, 1);
    // Beats (text windows in sections.tsx): the arcs sweep in and open wide (0-0.1),
    // drift while the mission text shows between them (0.1-0.34), then meet and fade
    // (0.34-0.42); the star grows (0.36-0.46) and holds, slowly, under the second text
    // (0.46-0.66); then bloom, flash and tunnel run with no text on screen.
    u.uArc!.value =
      0.45 * easeOutCubic(range(pin, 0, 0.1)) + 0.07 * range(pin, 0.1, 0.34) + 0.48 * easeInOutCubic(range(pin, 0.34, 0.42));
    u.uStar!.value =
      pin < 0.36
        ? 0
        : 0.04 + 0.51 * easeOutCubic(range(pin, 0.36, 0.46)) + 0.11 * range(pin, 0.46, 0.66) + 0.34 * easeInOutCubic(range(pin, 0.66, 0.73));
    const flashIn = range(pin, 0.69, 0.74);
    const flashOut = range(pin, 0.74, 0.81);
    u.uFlash!.value = flashIn * (1 - flashOut);
    u.uOpacity!.value = 1 - range(pin, 0.76, 0.8);
    if (starMesh.current) starMesh.current.visible = u.uOpacity!.value > 0.001;

    // Tunnel: speeds up through the end of the section, fades as "How it works" arrives.
    const tunnel = range(pin, 0.74, 0.8) * (1 - range(s.how.view, 0.08, 0.3));
    streakMaterial.opacity = tunnel;
    flyerMaterial.opacity = 0.999 * tunnel;
    const speed = lerp(8, 70, easeInOutCubic(range(pin, 0.74, 1)));
    const instanced = streaks.current;
    if (instanced) {
      instanced.visible = tunnel > 0.001;
      lanes.forEach((lane, i) => {
        lane.z += speed * lane.speed * Math.min(delta, 0.05);
        if (lane.z > 8) lane.z -= 95;
        o.position.set(Math.cos(lane.angle) * lane.radius, Math.sin(lane.angle) * lane.radius, lane.z);
        o.rotation.set(0, 0, 0);
        o.scale.set(1, 1, 1.5 + speed * 0.12 * lane.speed);
        o.updateMatrix();
        instanced.setMatrixAt(i, o.matrix);
      });
      instanced.instanceMatrix.needsUpdate = true;
    }
    const f = flyers.current;
    if (f) {
      f.visible = tunnel > 0.001;
      flyerLanes.forEach((lane, i) => {
        lane.z += speed * 0.35 * Math.min(delta, 0.05);
        if (lane.z > 8) lane.z -= 70;
        o.position.set(Math.cos(lane.angle) * lane.radius, Math.sin(lane.angle) * lane.radius, lane.z);
        o.rotation.set(clock.elapsedTime * (0.5 + lane.spin), clock.elapsedTime * 0.7, 0);
        o.scale.setScalar(0.32);
        o.updateMatrix();
        f.setMatrixAt(i, o.matrix);
      });
      f.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <group ref={group}>
      <group ref={starMesh}>
        <mesh frustumCulled={false} renderOrder={20} material={starMaterial}>
          <planeGeometry args={[2, 2]} />
        </mesh>
      </group>
      <instancedMesh ref={streaks} args={[streakGeometry, streakMaterial, count]} frustumCulled={false} />
      <instancedMesh ref={flyers} args={[roundedCube(), flyerMaterial, flyerLanes.length]} frustumCulled={false} />
    </group>
  );
}
