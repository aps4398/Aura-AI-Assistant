import * as THREE from "three";
import { LoadedVrmResult } from "../avatar/vrmLoader";

interface HoloUniforms {
  baseWeight: number;
  uHoloTime: { value: number };
  uHoloAudio: { value: number };
  uHoloStrength: { value: number };
  uHoloColor: { value: THREE.Color };
}

/**
 * Non-destructive holographic shader enhancement for VRM avatars.
 * Uses subtle Fresnel rim lighting, delicate animated scanlines, and micro-flicker
 * while preserving facial detail, skin tones, eyes, corneas, eyelashes, and teeth.
 */
export class HologramEffects {
  private shaderUniforms: HoloUniforms[] = [];
  private patchedMaterials = new WeakSet<THREE.Material>();

  private classifyMaterial(name: string): "cornea" | "eye" | "face" | "body" {
    const n = name.toLowerCase();
    if (/cornea/.test(n)) return "cornea";
    if (/eyeball|eyes|iris|pupil|eyelash|lash|brow|teeth|caruncle/.test(n)) return "eye";
    if (/head|face|skin/.test(n)) return "face";
    return "body";
  }

  public bindVrm(loaded: LoadedVrmResult): void {
    this.shaderUniforms = [];

    for (const [mat] of loaded.originalMaterials.entries()) {
      const kind = this.classifyMaterial(mat.name || "");
      // Never inject hologram scanlines over corneas or eyeballs so eyes stay lifelike and clear
      if (kind === "cornea" || kind === "eye") continue;

      if (this.patchedMaterials.has(mat)) continue;
      this.patchedMaterials.add(mat);

      const baseWeight = kind === "face" ? 0.30 : 0.85;
      const uniforms: HoloUniforms = {
        baseWeight,
        uHoloTime: { value: 0 },
        uHoloAudio: { value: 0 },
        uHoloStrength: { value: baseWeight },
        uHoloColor: { value: new THREE.Color(0x22d3ee) },
      };
      this.shaderUniforms.push(uniforms);

      mat.customProgramCacheKey = () => `aura-holo-${kind}`;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uHoloTime = uniforms.uHoloTime;
        shader.uniforms.uHoloAudio = uniforms.uHoloAudio;
        shader.uniforms.uHoloStrength = uniforms.uHoloStrength;
        shader.uniforms.uHoloColor = uniforms.uHoloColor;

        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            `#include <common>
            varying vec3 vAuraWorldPos;
            varying vec3 vAuraWorldNormal;`
          )
          .replace(
            "#include <worldpos_vertex>",
            `#include <worldpos_vertex>
            vAuraWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
            vAuraWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
          );

        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
            uniform float uHoloTime;
            uniform float uHoloAudio;
            uniform float uHoloStrength;
            uniform vec3 uHoloColor;
            varying vec3 vAuraWorldPos;
            varying vec3 vAuraWorldNormal;`
          )
          .replace(
            "#include <emissivemap_fragment>",
            `#include <emissivemap_fragment>
            if (uHoloStrength > 0.01) {
              vec3 viewDir = normalize(cameraPosition - vAuraWorldPos);
              float fresnel = pow(1.0 - max(0.0, abs(dot(viewDir, normalize(vAuraWorldNormal)))), 2.8);
              float scan = 0.5 + 0.5 * sin(vAuraWorldPos.y * 85.0 - uHoloTime * 5.2);
              float sweep = smoothstep(0.09, 0.0, abs(fract(vAuraWorldPos.y * 0.42 - uHoloTime * 0.14) - 0.5));
              float flicker = 0.96 + 0.04 * sin(uHoloTime * 23.0);
              vec3 rimGlow = uHoloColor * fresnel * (0.65 + uHoloAudio * 0.85) * flicker;
              vec3 scanGlow = uHoloColor * (scan * 0.08 + sweep * 0.24 * (1.0 + uHoloAudio));
              totalEmissiveRadiance += (rimGlow + scanGlow) * uHoloStrength;
            }`
          );
      };
      mat.needsUpdate = true;
    }
  }

  public update(
    loaded: LoadedVrmResult | null,
    time: number,
    audioLevel: number,
    tintColor: THREE.Color,
    enabled: boolean,
    opacity: number,
    glowIntensity: number
  ): void {
    if (!loaded) return;

    const effGlow = enabled ? glowIntensity : 0;
    for (const [mat, orig] of loaded.originalMaterials.entries()) {
      const kind = this.classifyMaterial(mat.name || "");
      if (kind === "cornea") {
        mat.transparent = true;
        mat.opacity = 0.14;
        mat.depthWrite = false;
        continue;
      }

      if (!enabled) {
        mat.transparent = orig.transparent;
        mat.opacity = orig.opacity;
        mat.emissive.copy(orig.emissive);
        mat.emissiveIntensity = orig.emissiveIntensity;
        continue;
      }

      // Preserve crystal-clear facial features and eyes with zero alpha-sorting flicker
      if (kind === "eye") {
        mat.transparent = orig.transparent;
        mat.opacity = orig.opacity;
        mat.depthWrite = orig.depthWrite;
        mat.emissive.copy(orig.emissive).lerp(tintColor, 0.03 * effGlow);
        mat.emissiveIntensity = orig.emissiveIntensity + 0.02 * effGlow;
      } else if (kind === "face") {
        const makeFaceTransparent = opacity < 0.89;
        const faceOpacity = makeFaceTransparent ? Math.max(0.84, opacity) : orig.opacity;
        mat.transparent = orig.transparent || makeFaceTransparent;
        mat.opacity = makeFaceTransparent ? orig.opacity * faceOpacity : orig.opacity;
        mat.depthWrite = orig.depthWrite;
        mat.emissive.copy(orig.emissive).lerp(tintColor, 0.06 * effGlow);
        mat.emissiveIntensity = orig.emissiveIntensity + 0.04 * effGlow;
      } else {
        const makeBodyTransparent = opacity < 0.96;
        mat.transparent = orig.transparent || makeBodyTransparent;
        mat.opacity = makeBodyTransparent ? orig.opacity * opacity : orig.opacity;
        mat.depthWrite = orig.depthWrite;
        mat.emissive.copy(orig.emissive).lerp(tintColor, 0.11 * effGlow);
        mat.emissiveIntensity = orig.emissiveIntensity + 0.07 * effGlow;
      }
    }

    for (const u of this.shaderUniforms) {
      u.uHoloTime.value = time;
      u.uHoloAudio.value = enabled ? audioLevel : 0;
      u.uHoloColor.value.copy(tintColor);
      u.uHoloStrength.value = enabled ? Math.min(0.95, effGlow * u.baseWeight) : 0;
    }
  }
}
