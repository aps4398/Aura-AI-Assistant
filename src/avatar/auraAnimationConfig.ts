/**
 * Typed configuration & deterministic state mapping derived from the integrated
 * `Aura-Animation` repository (`public/aura-animation/settings.json`).
 */

export type AnimationBehaviorState =
  | "IDLE"
  | "LISTENING"
  | "THINKING"
  | "SPEAKING"
  | "GREETING"
  | "EMOTIONAL";

export type ManualAnimationPreset =
  | "wave"
  | "happy"
  | "sad"
  | "angry"
  | "surprised"
  | "thinking"
  | "confused"
  | "goodbye"
  | "idle";

export interface AuraAnimationRepoSettings {
  model?: string;
  animations?: Record<string, string[]>;
  idle?: {
    basePose?: boolean;
    armDrop?: number;
    armForward?: number;
    elbow?: number;
    handCurl?: number;
    breath?: { period?: number; amount?: number };
    sway?: { period?: number; amount?: number };
    drift?: { amount?: number };
    plantFeet?: boolean;
    crouch?: number;
  };
  thinking?: string[];
  talking?: {
    enabled?: boolean;
    intensity?: number;
    speed?: number;
  };
  animation?: {
    crossFadeDuration?: number;
    idleBackToBack?: boolean;
  };
  expressions?: Record<string, { face: string; weight: number }>;
  autoBlink?: boolean;
  lookAt?: { enabled?: boolean };
}

export const AURA_ANIM_BASE_PATH = "/aura-animation";
export const AURA_ANIM_SETTINGS_PATH = `${AURA_ANIM_BASE_PATH}/settings.json`;

/** Fallback settings aligned with `public/aura-animation/settings.json`. */
export const DEFAULT_AURA_ANIM_CONFIG: Required<
  Pick<AuraAnimationRepoSettings, "idle" | "talking" | "animation" | "thinking">
> = {
  idle: {
    basePose: true,
    armDrop: 72,
    armForward: 7,
    elbow: 10,
    handCurl: 0.35,
    breath: { period: 4.2, amount: 1 },
    sway: { period: 9.7, amount: 1 },
    drift: { amount: 1 },
    plantFeet: true,
    crouch: 0.006,
  },
  thinking: [
    "animations/Thinking.vrma",
    "animations/LookAround.vrma",
  ],
  talking: {
    enabled: true,
    intensity: 1,
    speed: 1,
  },
  animation: {
    crossFadeDuration: 0.55,
    idleBackToBack: false,
  },
};

export function resolveAuraAnimUrl(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, "");
  return `${AURA_ANIM_BASE_PATH}/${clean}`;
}

/**
 * Normalizes `"Wave"`, `"Wave.vrma"`, or `"animations/Wave.vrma"` to `"animations/Wave.vrma"`.
 */
export function normalizeClipPath(nameOrPath: string): string {
  const trimmed = nameOrPath.trim().replace(/^\/+/, "");
  if (trimmed.startsWith("animations/")) {
    return trimmed.endsWith(".vrma") ? trimmed : `${trimmed}.vrma`;
  }
  const withExt = trimmed.endsWith(".vrma") ? trimmed : `${trimmed}.vrma`;
  return `animations/${withExt}`;
}

/**
 * High-priority core clips preloaded immediately on avatar attach so every required
 * trigger responds instantaneously without fetch latency.
 */
export const CORE_PRELOAD_CLIPS: readonly string[] = [
  "animations/Wave.vrma",
  "animations/Peace.vrma",
  "animations/Sad.vrma",
  "animations/Angry.vrma",
  "animations/Surprised.vrma",
  "animations/Thinking.vrma",
  "animations/LookAround.vrma",
  "animations/Goodbye.vrma",
  "animations/Relax.vrma",
];

/**
 * Deterministic 1-to-1 emotion/intent to VRMA clip map (no random selection).
 */
export const EMOTION_CLIP_MAP: Record<string, string | null> = {
  greeting: "animations/Wave.vrma",
  happy: "animations/Peace.vrma",
  sad: "animations/Sad.vrma",
  angry: "animations/Angry.vrma",
  surprised: "animations/Surprised.vrma",
  thinking: "animations/Thinking.vrma",
  confused: "animations/LookAround.vrma",
  concerned: "animations/Sad.vrma",
  goodbye: "animations/Goodbye.vrma",
  relaxed: "animations/Relax.vrma",
  listening: null,
  neutral: null,
};

/** All 19 VRMA clips bundled from `https://github.com/aps4398/Aura-Animation`. */
export const ALL_AURA_ANIMATION_CLIPS: readonly string[] = [
  "animations/Angry.vrma",
  "animations/Blush.vrma",
  "animations/Clapping.vrma",
  "animations/FullBody.vrma",
  "animations/Goodbye.vrma",
  "animations/Greeting.vrma",
  "animations/Jump.vrma",
  "animations/LookAround.vrma",
  "animations/Peace.vrma",
  "animations/Pose.vrma",
  "animations/Relax.vrma",
  "animations/Sad.vrma",
  "animations/Shoot.vrma",
  "animations/Sleepy.vrma",
  "animations/Spin.vrma",
  "animations/Squat.vrma",
  "animations/Surprised.vrma",
  "animations/Thinking.vrma",
  "animations/Wave.vrma",
];

export async function loadAuraAnimRepoSettings(): Promise<AuraAnimationRepoSettings> {
  try {
    const res = await fetch(AURA_ANIM_SETTINGS_PATH, { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as AuraAnimationRepoSettings;
  } catch (err) {
    console.warn("[AURA] Could not fetch Aura-Animation settings.json; using defaults:", err);
    return DEFAULT_AURA_ANIM_CONFIG;
  }
}
