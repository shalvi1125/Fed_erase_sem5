import { Color, MeshPhysicalMaterial, type WebGLProgramParametersWithUniforms } from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

/** One rounded-cube geometry shared by every cube in the scene. */
let cubeGeometry: RoundedBoxGeometry | null = null;
export function roundedCube(): RoundedBoxGeometry {
  cubeGeometry ??= new RoundedBoxGeometry(1, 1, 1, 3, 0.085);
  return cubeGeometry;
}

export interface GlassOptions {
  base: string;
  rim: string;
  rimStrength?: number;
  roughness?: number;
  opacity?: number;
  /** How strongly the studio lights reflect (low for top-lit grids, which would wash out). */
  envIntensity?: number;
}

/**
 * Dark "glass" with clear-coat reflections. Per-instance colours (setColorAt) drive
 * ONLY the emission, so one InstancedMesh can hold deep, bright and white-hot cubes;
 * a fresnel rim adds the thin bright edges seen in the reference.
 */
export function glowGlass({ base, rim, rimStrength = 1.4, roughness = 0.16, opacity = 1, envIntensity = 1.6 }: GlassOptions) {
  const material = new MeshPhysicalMaterial({
    color: new Color(base),
    roughness,
    metalness: 0.15,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
    reflectivity: 0.6,
    envMapIntensity: envIntensity,
    emissive: new Color("#ffffff"),
    emissiveIntensity: 1,
    transparent: opacity < 1,
    opacity,
  });
  const rimUniform = { value: new Color(rim).multiplyScalar(rimStrength) };
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uRim = rimUniform;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uRim;")
      // Instance colour must not tint the diffuse term; it is the glow amount.
      .replace("#include <color_fragment>", "")
      .replace(
        "#include <emissivemap_fragment>",
        [
          "#include <emissivemap_fragment>",
          // three.js defines USE_INSTANCING_COLOR only in the vertex shader; the
          // fragment side sees USE_COLOR (no geometry here has vertex colours).
          "#if defined( USE_COLOR )",
          "  totalEmissiveRadiance *= vColor.rgb;",
          "#else",
          "  totalEmissiveRadiance *= 0.0;",
          "#endif",
          "{",
          "  float facing = abs( dot( normalize( normal ), normalize( vViewPosition ) ) );",
          "  totalEmissiveRadiance += uRim * pow( 1.0 - facing, 3.0 );",
          "}",
        ].join("\n"),
      );
  };
  material.customProgramCacheKey = () => "federase-glow-glass";
  return { material, rim: rimUniform };
}

/** Emission levels used as instance colours (values above 1 feed the bloom pass). */
export const GLOW = {
  deep: new Color(0.02, 0.05, 0.22),
  blue: new Color(0.08, 0.3, 1.05),
  bright: new Color(0.35, 0.75, 1.8),
  frost: new Color(1.1, 1.3, 1.6),
  hot: new Color(3.2, 3.4, 3.8),
} as const;
