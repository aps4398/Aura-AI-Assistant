import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { VrmModelInfo } from "../types/aura";

export interface LoadedVrmResult {
  vrm: VRM;
  info: VrmModelInfo;
  originalMaterials: Map<THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial, {
    emissive: THREE.Color;
    emissiveIntensity: number;
    transparent: boolean;
    opacity: number;
  }>;
  dispose: () => void;
}

const KNOWN_MOUTH_PRESETS = ["aa", "ih", "ou", "ee", "oh", "a", "i", "u", "e", "o"];
const KNOWN_BLINK_PRESETS = ["blink", "blinkLeft", "blinkRight"];
const KNOWN_HAPPY_PRESETS = ["happy", "joy"];

function detectMeta(vrm: VRM, fallbackName: string, sizeBytes?: number): VrmModelInfo {
  const meta = vrm.meta as unknown as {
    name?: string;
    metaVersion?: string;
    authors?: string[];
    author?: string;
  };
  const version: "0.x" | "1.0" = meta?.metaVersion === "1" ? "1.0" : "0.x";
  const name = (meta?.name || fallbackName || "VRM Avatar").replace(/\.vrm$/i, "");
  const author =
    Array.isArray(meta?.authors) && meta.authors.length > 0
      ? meta.authors.join(", ")
      : meta?.author || "Unknown";

  const exprManager = vrm.expressionManager;
  const expressions: string[] = [];
  if (exprManager) {
    const map = exprManager.expressionMap;
    if (map) {
      for (const key of Object.keys(map)) {
        expressions.push(key);
      }
    }
  }

  const lower = new Set(expressions.map((e) => e.toLowerCase()));
  const hasMouthShapes = KNOWN_MOUTH_PRESETS.some((p) => lower.has(p));
  const hasBlink = KNOWN_BLINK_PRESETS.some((p) => lower.has(p.toLowerCase()));
  const hasHappy = KNOWN_HAPPY_PRESETS.some((p) => lower.has(p));

  return {
    name,
    version,
    author,
    expressions,
    hasMouthShapes,
    hasBlink,
    hasHappy,
    sizeBytes,
  };
}

/**
 * Loads a real VRM 1.0 or VRM 0.x humanoid model from a URL or object URL,
 * normalizes its height and grounding, records original material properties
 * so hologram glow/opacity sliders stay non-destructive, and extracts capabilities.
 */
export async function loadVrmModel(
  url: string,
  fallbackName = "AURA.vrm",
  targetFloorY = 0.22,
  sizeBytes?: number
): Promise<LoadedVrmResult> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));

  const gltf = await loader.loadAsync(url);
  const vrm = gltf.userData.vrm as VRM | undefined;

  if (!vrm) {
    throw new Error(
      "The selected file did not contain valid VRM 1.0 or 0.x humanoid metadata. Please export a standard .vrm avatar."
    );
  }

  // Apply official orientation normalization for VRM 0.x avatars
  try {
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.removeUnnecessaryJoints(gltf.scene);
    if (vrm.meta?.metaVersion === "0") {
      VRMUtils.rotateVRM0(vrm);
    }
  } catch {
    // Non-fatal across minor VRM variants
  }

  // Disable frustum culling to avoid disappearing skinned parts during animation
  vrm.scene.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.frustumCulled = false;
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });

  // Normalize height to ~1.62m so any VRM fits comfortably above the holographic dais
  const rawBox = new THREE.Box3().setFromObject(vrm.scene);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);
  const desiredHeight = 1.62;
  if (rawSize.y > 0.1) {
    const scaleFactor = desiredHeight / rawSize.y;
    vrm.scene.scale.setScalar(scaleFactor);
  }

  // Align feet flush with targetFloorY and center horizontally
  vrm.scene.updateMatrixWorld(true);
  const scaledBox = new THREE.Box3().setFromObject(vrm.scene);
  const center = new THREE.Vector3();
  scaledBox.getCenter(center);
  vrm.scene.position.set(-center.x, targetFloorY - scaledBox.min.y, -center.z);

  // Relax arms down naturally from T-pose if humanoid bones exist
  const leftUpperArm = vrm.humanoid?.getNormalizedBoneNode("leftUpperArm");
  const rightUpperArm = vrm.humanoid?.getNormalizedBoneNode("rightUpperArm");
  if (leftUpperArm) leftUpperArm.rotation.z = 1.18;
  if (rightUpperArm) rightUpperArm.rotation.z = -1.18;

  // Store original PBR material properties for live holographic transparency/tint adjustments
  const originalMaterials = new Map<
    THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
    {
      emissive: THREE.Color;
      emissiveIntensity: number;
      transparent: boolean;
      opacity: number;
    }
  >();

  vrm.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (
        mat instanceof THREE.MeshStandardMaterial ||
        mat instanceof THREE.MeshPhysicalMaterial
      ) {
        if (!originalMaterials.has(mat)) {
          originalMaterials.set(mat, {
            emissive: mat.emissive.clone(),
            emissiveIntensity: mat.emissiveIntensity,
            transparent: mat.transparent,
            opacity: mat.opacity,
          });
        }
      }
    }
  });

  const info = detectMeta(vrm, fallbackName, sizeBytes);

  const dispose = () => {
    VRMUtils.deepDispose(vrm.scene);
  };

  return { vrm, info, originalMaterials, dispose };
}

export function applyHologramLookToVrm(
  result: LoadedVrmResult,
  tintColor: THREE.Color,
  opacity: number,
  glowIntensity: number,
  audioLevel: number
): void {
  const isTranslucent = opacity < 0.99;
  for (const [mat, orig] of result.originalMaterials.entries()) {
    const isEyeOrFace = /eye|iris|pupil|lash|brow|cornea/i.test(mat.name || "");
    const targetOpacity = isEyeOrFace
      ? Math.min(1, orig.opacity * (0.65 + opacity * 0.35))
      : orig.opacity * opacity;

    mat.transparent = orig.transparent || isTranslucent;
    mat.opacity = targetOpacity;
    // Keep subtle cyan holographic edge illumination without washing out human skin tones
    const glowFactor = (isEyeOrFace ? 0.08 : 0.16) * glowIntensity + audioLevel * 0.14;
    mat.emissive.copy(orig.emissive).lerp(tintColor, Math.min(0.65, glowFactor * 1.3));
    mat.emissiveIntensity = Math.max(orig.emissiveIntensity, glowFactor);
  }
}
