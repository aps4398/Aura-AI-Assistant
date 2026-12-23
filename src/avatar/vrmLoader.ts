import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  VRM,
  VRMHumanBoneName,
  VRMLoaderPlugin,
  VRMUtils,
} from "@pixiv/three-vrm";
import { VrmModelInfo } from "../types/aura";

export interface VrmOrientationInfo {
  /** +1 if character's left arm extends along +X in normalized bone local space (VRM 1.0), -1 if -X (VRM 0.x). */
  armLeftDirX: 1 | -1;
  /** +1 if character faces +Z in normalized bone local space (VRM 1.0), -1 if -Z (VRM 0.x). */
  frontDirZ: 1 | -1;
  /** Lower-arm rest direction helper for computing wrist/finger curl signs cleanly. */
  fingerCurlSignLeft: 1 | -1;
  fingerCurlSignRight: 1 | -1;
}

export interface LoadedVrmResult {
  vrm: VRM;
  info: VrmModelInfo;
  orientation: VrmOrientationInfo;
  originalMaterials: Map<
    THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
    {
      emissive: THREE.Color;
      emissiveIntensity: number;
      transparent: boolean;
      opacity: number;
      depthWrite: boolean;
      roughness: number;
      metalness: number;
    }
  >;
  dispose: () => void;
}

const MOUTH_ALIAS_MAP: Record<string, string[]> = {
  A: ["aa", "a"],
  I: ["ih", "i"],
  U: ["ou", "u"],
  E: ["ee", "e"],
  O: ["oh", "o"],
};

const EMOTION_ALIAS_MAP: Record<string, string[]> = {
  happy: ["happy", "joy"],
  sad: ["sad", "sorrow"],
  angry: ["angry"],
  surprised: ["surprised"],
  relaxed: ["relaxed", "fun"],
  neutral: ["neutral"],
};

const FINGER_PROXIMAL_BONES: VRMHumanBoneName[] = [
  "leftIndexProximal",
  "leftMiddleProximal",
  "leftRingProximal",
  "leftLittleProximal",
  "rightIndexProximal",
  "rightMiddleProximal",
  "rightRingProximal",
  "rightLittleProximal",
];

export function resolveExpressionKey(
  available: Set<string>,
  candidates: string[]
): string | null {
  for (const key of candidates) {
    if (available.has(key)) return key;
  }
  const lowerLookup = new Map<string, string>();
  for (const key of available) {
    lowerLookup.set(key.toLowerCase(), key);
  }
  for (const key of candidates) {
    const hit = lowerLookup.get(key.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

/**
 * Inspects the actual rest-pose bone positions in normalized space so rotations
 * work accurately for BOTH VRM 0.x (facing -Z, left arm -X) and VRM 1.0 (facing +Z, left arm +X).
 */
export function detectVrmOrientation(vrm: VRM): VrmOrientationInfo {
  const h = vrm.humanoid;
  const fallback: VrmOrientationInfo = {
    armLeftDirX: vrm.meta?.metaVersion === "1" ? 1 : -1,
    frontDirZ: vrm.meta?.metaVersion === "1" ? 1 : -1,
    fingerCurlSignLeft: vrm.meta?.metaVersion === "1" ? -1 : 1,
    fingerCurlSignRight: vrm.meta?.metaVersion === "1" ? 1 : -1,
  };
  if (!h) return fallback;

  let armLeftDirX: 1 | -1 = fallback.armLeftDirX;
  const lLower = h.getNormalizedBoneNode("leftLowerArm");
  if (lLower && Math.abs(lLower.position.x) > 0.01) {
    armLeftDirX = lLower.position.x >= 0 ? 1 : -1;
  }

  let frontDirZ: 1 | -1 = fallback.frontDirZ;
  const lEye = h.getNormalizedBoneNode("leftEye");
  if (lEye && Math.abs(lEye.position.z) > 0.01) {
    frontDirZ = lEye.position.z >= 0 ? 1 : -1;
  }

  // Right-hand rule around +Z:
  // If fingers extend along -X (VRM 0.x), +Z rotation bends palm-side downward (-Y).
  // If fingers extend along +X (VRM 1.0), -Z rotation bends palm-side downward (-Y).
  const fingerCurlSignLeft: 1 | -1 = armLeftDirX < 0 ? 1 : -1;
  const fingerCurlSignRight: 1 | -1 = -fingerCurlSignLeft as 1 | -1;

  return {
    armLeftDirX,
    frontDirZ,
    fingerCurlSignLeft,
    fingerCurlSignRight,
  };
}

/**
 * Applies a anatomically natural relaxed standing rest pose with BOTH hands DOWN
 * beside the hips/upper thighs, relaxed shoulders, slight elbow flexion, and gently
 * curled fingers (never T-pose, never A-pose, never raised arms).
 */
export function applyRelaxedStandingPose(
  vrm: VRM,
  orientation: VrmOrientationInfo
): void {
  const h = vrm.humanoid;
  if (!h) return;

  // Lower left arm downward (-Y): for left arm along -X (VRM 0.x), +Z moves -X -> -Y.
  const downSignL = orientation.armLeftDirX < 0 ? 1 : -1;
  const downSignR = -downSignL;
  // Forward swing sign around +X for a lowered arm (along -Y):
  // In XYZ Euler order after lowering to -Y, +X moves -Y toward +Z (local).
  // Wait: world forward (+Z) is local -Z for VRM 0.x (frontDirZ = -1) and local +Z for VRM 1.0.
  const forwardArmX = -orientation.frontDirZ * 0.04;
  // Elbow bends forearm gently forward toward viewer (+Z world) for BOTH VRM 0.x and VRM 1.0:
  // Right-hand rule around +Y: Ry(-theta) sends (-X -> -Z in VRM 0.x) and (+X -> +Z in VRM 1.0).
  const elbowBendL = -0.18;
  const elbowBendR = 0.18;

  const lShoulder = h.getNormalizedBoneNode("leftShoulder");
  const rShoulder = h.getNormalizedBoneNode("rightShoulder");
  if (lShoulder) lShoulder.rotation.set(0, 0, downSignL * 0.03);
  if (rShoulder) rShoulder.rotation.set(0, 0, downSignR * 0.03);

  const lUpper = h.getNormalizedBoneNode("leftUpperArm");
  const rUpper = h.getNormalizedBoneNode("rightUpperArm");
  if (lUpper) lUpper.rotation.set(forwardArmX, 0, downSignL * 1.40);
  if (rUpper) rUpper.rotation.set(forwardArmX, 0, downSignR * 1.40);

  const lLower = h.getNormalizedBoneNode("leftLowerArm");
  const rLower = h.getNormalizedBoneNode("rightLowerArm");
  if (lLower) lLower.rotation.set(0, elbowBendL, 0);
  if (rLower) rLower.rotation.set(0, elbowBendR, 0);

  const lHand = h.getNormalizedBoneNode("leftHand");
  const rHand = h.getNormalizedBoneNode("rightHand");
  if (lHand) lHand.rotation.set(0, 0, 0);
  if (rHand) rHand.rotation.set(0, 0, 0);

  // Gently curled resting fingers (inward toward palm, never hyperextended backward)
  const fingers = ["Index", "Middle", "Ring", "Little"] as const;
  const sides = [
    { side: "left", curlSign: orientation.fingerCurlSignLeft },
    { side: "right", curlSign: orientation.fingerCurlSignRight },
  ] as const;

  for (const { side, curlSign } of sides) {
    for (let i = 0; i < fingers.length; i++) {
      const f = fingers[i];
      const base = 0.16 + i * 0.045;
      const prox = h.getNormalizedBoneNode(`${side}${f}Proximal` as VRMHumanBoneName);
      const inter = h.getNormalizedBoneNode(`${side}${f}Intermediate` as VRMHumanBoneName);
      const dist = h.getNormalizedBoneNode(`${side}${f}Distal` as VRMHumanBoneName);
      if (prox) prox.rotation.set(0, 0, curlSign * base);
      if (inter) inter.rotation.set(0, 0, curlSign * (base * 1.2));
      if (dist) dist.rotation.set(0, 0, curlSign * (base * 0.7));
    }

    const thumbP = h.getNormalizedBoneNode(`${side}ThumbProximal` as VRMHumanBoneName);
    const thumbI = h.getNormalizedBoneNode(`${side}ThumbIntermediate` as VRMHumanBoneName);
    if (thumbP) {
      thumbP.rotation.set(0, -orientation.frontDirZ * curlSign * 0.12, curlSign * 0.14);
    }
    if (thumbI) {
      thumbI.rotation.set(0, 0, curlSign * 0.10);
    }
  }
}

function inspectVrm(
  vrm: VRM,
  fallbackName: string,
  sizeBytes?: number
): VrmModelInfo {
  const meta = vrm.meta as unknown as {
    name?: string;
    metaVersion?: string;
    authors?: string[];
    author?: string;
  };
  const version: "0.x" | "1.0" = meta?.metaVersion === "1" ? "1.0" : "0.x";
  const name = (meta?.name || fallbackName || "AURA").replace(/\.vrm$/i, "");
  const author =
    Array.isArray(meta?.authors) && meta.authors.length > 0
      ? meta.authors.join(", ")
      : meta?.author || "AURA Studio";

  const expressions: string[] = [];
  if (vrm.expressionManager?.expressionMap) {
    expressions.push(...Object.keys(vrm.expressionManager.expressionMap));
  }
  const avail = new Set(expressions);

  const supportedMouthShapes = Object.entries(MOUTH_ALIAS_MAP)
    .filter(([, keys]) => resolveExpressionKey(avail, keys) !== null)
    .map(([label]) => label);

  const supportedEmotions = Object.entries(EMOTION_ALIAS_MAP)
    .filter(([, keys]) => resolveExpressionKey(avail, keys) !== null)
    .map(([label]) => label);

  const hasBlink = resolveExpressionKey(avail, ["blink"]) !== null;
  const hasBlinkLR =
    resolveExpressionKey(avail, ["blinkLeft", "blink_l"]) !== null &&
    resolveExpressionKey(avail, ["blinkRight", "blink_r"]) !== null;

  const hasFingerBones = Boolean(
    vrm.humanoid &&
      FINGER_PROXIMAL_BONES.some(
        (bone) => vrm.humanoid!.getNormalizedBoneNode(bone) !== null
      )
  );
  const hasEyeBones = Boolean(
    vrm.humanoid &&
      vrm.humanoid.getNormalizedBoneNode("leftEye") &&
      vrm.humanoid.getNormalizedBoneNode("rightEye")
  );
  const boneCount = vrm.humanoid
    ? Object.keys(vrm.humanoid.humanBones).length
    : 0;

  return {
    name,
    version,
    author,
    expressions,
    supportedEmotions,
    supportedMouthShapes,
    hasMouthShapes: supportedMouthShapes.length > 0,
    hasBlink,
    hasBlinkLR,
    hasHappy: resolveExpressionKey(avail, EMOTION_ALIAS_MAP.happy) !== null,
    hasSad: resolveExpressionKey(avail, EMOTION_ALIAS_MAP.sad) !== null,
    hasAngry: resolveExpressionKey(avail, EMOTION_ALIAS_MAP.angry) !== null,
    hasSurprised:
      resolveExpressionKey(avail, EMOTION_ALIAS_MAP.surprised) !== null,
    hasRelaxed: resolveExpressionKey(avail, EMOTION_ALIAS_MAP.relaxed) !== null,
    hasNeutral: resolveExpressionKey(avail, EMOTION_ALIAS_MAP.neutral) !== null,
    hasFingerBones,
    hasEyeBones,
    boneCount,
    sizeBytes,
  };
}

/**
 * Loads a VRM 1.0 or VRM 0.x humanoid avatar via GLTFLoader + VRMLoaderPlugin.
 * Preserves original facial textures, eyes, corneas, hair, clothes, and skeleton.
 * Scales cleanly to fit the holographic projection dais and grounds feet flush.
 */
export async function loadVrmModel(
  url: string,
  fallbackName = "aura.vrm",
  targetFloorY = 0.22,
  sizeBytes?: number
): Promise<LoadedVrmResult> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));

  const gltf = await loader.loadAsync(url);
  const vrm = gltf.userData.vrm as VRM | undefined;

  if (!vrm) {
    throw new Error(
      "The file did not contain valid VRM humanoid data. Please provide a compatible .vrm model."
    );
  }

  // Safely normalize VRM 0.x facing direction (+Z world forward)
  try {
    if (vrm.meta?.metaVersion === "0") {
      VRMUtils.rotateVRM0(vrm);
    }
  } catch (err) {
    console.warn("[AURA] VRM 0.x rotation normalization skipped:", err);
  }

  // Ensure skinned meshes stay visible across head/body motion
  vrm.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
  });

  // Normalize height to 1.66m so the full realistic female body sits cleanly inside the projection column
  vrm.scene.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(vrm.scene);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);
  const desiredHeight = 1.66;
  if (rawSize.y > 0.1) {
    const scaleFactor = desiredHeight / rawSize.y;
    vrm.scene.scale.setScalar(scaleFactor);
  }

  // Ground feet flush on the dais surface and center horizontally
  vrm.scene.updateMatrixWorld(true);
  const scaledBox = new THREE.Box3().setFromObject(vrm.scene);
  const center = new THREE.Vector3();
  scaledBox.getCenter(center);
  vrm.scene.position.set(-center.x, targetFloorY - scaledBox.min.y, -center.z);

  // Detect exact bone orientation from the loaded model's rest pose & lower both arms naturally
  const orientation = detectVrmOrientation(vrm);
  applyRelaxedStandingPose(vrm, orientation);

  // Snapshot original materials cleanly so HologramEffects can toggle on/off non-destructively
  const originalMaterials = new Map<
    THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
    {
      emissive: THREE.Color;
      emissiveIntensity: number;
      transparent: boolean;
      opacity: number;
      depthWrite: boolean;
      roughness: number;
      metalness: number;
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
            depthWrite: mat.depthWrite,
            roughness: mat.roughness,
            metalness: mat.metalness,
          });
        }
        // Keep facial textures crisp
        if (mat.map) {
          mat.map.anisotropy = 4;
        }
        // Ensure cornea glass stays crystal clear and never writes depth over the iris
        if (/cornea/i.test(mat.name || "")) {
          mat.transparent = true;
          mat.opacity = 0.14;
          mat.depthWrite = false;
          mat.roughness = 0.06;
        }
        if (/lash/i.test(mat.name || "")) {
          mat.alphaTest = 0.35;
          mat.depthWrite = true;
        }
      }
    }
  });

  // Update VRM once so normalized bones propagate immediately on frame 0
  vrm.update(0.016);

  const info = inspectVrm(vrm, fallbackName, sizeBytes);

  const dispose = () => {
    VRMUtils.deepDispose(vrm.scene);
  };

  return { vrm, info, orientation, originalMaterials, dispose };
}
