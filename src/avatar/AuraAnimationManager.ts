import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import {
  VRMAnimation,
  VRMAnimationLoaderPlugin,
  createVRMAnimationHumanoidTracks,
} from "@pixiv/three-vrm-animation";
import { AssistantExpression, AssistantState } from "../types/aura";
import {
  ALL_AURA_ANIMATION_CLIPS,
  AnimationBehaviorState,
  AuraAnimationRepoSettings,
  CORE_PRELOAD_CLIPS,
  DEFAULT_AURA_ANIM_CONFIG,
  EMOTION_CLIP_MAP,
  loadAuraAnimRepoSettings,
  normalizeClipPath,
  resolveAuraAnimUrl,
} from "./auraAnimationConfig";

export type AnimationLoadingStatus = "idle" | "loading" | "ready" | "partial" | "error";
export type AnimationPlaybackStatus = "idle" | "playing" | "blending_out" | "paused" | "loading";

export interface AuraAnimationStatusSnapshot {
  behaviorState: AnimationBehaviorState;
  activeMode: "vrma" | "procedural";
  activeClip: string | null;
  activeAction: string | null;
  activeActionTime: number;
  activeActionDuration: number;
  activeActionLoop: boolean;
  blendWeight: number;
  loadedClipCount: number;
  failedClipCount: number;
  totalCatalogClips: number;
  loadingStatus: AnimationLoadingStatus;
  playbackStatus: AnimationPlaybackStatus;
  isOneShotActive: boolean;
  lastError: string | null;
  loadedClips: string[];
  failedClips: string[];
}

// Bones preserved in relaxed procedural stance so greeting/thinking/emotional VRMA clips
// NEVER cause unnatural foot sliding, heel tilt, or knee drift on the emitter dais.
const LOWER_BODY_GROUNDED_BONES = new Set<VRMHumanBoneName>([
  "leftUpperLeg",
  "rightUpperLeg",
  "leftLowerLeg",
  "rightLowerLeg",
  "leftFoot",
  "rightFoot",
  "leftToes",
  "rightToes",
]);

// Eyes remain controlled by MovementController so blinking, gaze breaks, and eye contact stay natural.
const PROCEDURAL_PRIORITY_BONES = new Set<VRMHumanBoneName>([
  "leftEye",
  "rightEye",
]);

// Upper-body bones blended cleanly between procedural hands-down IDLE and active VRMA clips.
const BLENDED_BONES: readonly VRMHumanBoneName[] = [
  "hips",
  "spine",
  "chest",
  "upperChest",
  "neck",
  "head",
  "leftShoulder",
  "rightShoulder",
  "leftUpperArm",
  "rightUpperArm",
  "leftLowerArm",
  "rightLowerArm",
  "leftHand",
  "rightHand",
  "leftThumbMetacarpal",
  "leftThumbProximal",
  "leftThumbDistal",
  "leftIndexProximal",
  "leftIndexIntermediate",
  "leftIndexDistal",
  "leftMiddleProximal",
  "leftMiddleIntermediate",
  "leftMiddleDistal",
  "leftRingProximal",
  "leftRingIntermediate",
  "leftRingDistal",
  "leftLittleProximal",
  "leftLittleIntermediate",
  "leftLittleDistal",
  "rightThumbMetacarpal",
  "rightThumbProximal",
  "rightThumbDistal",
  "rightIndexProximal",
  "rightIndexIntermediate",
  "rightIndexDistal",
  "rightMiddleProximal",
  "rightMiddleIntermediate",
  "rightMiddleDistal",
  "rightRingProximal",
  "rightRingIntermediate",
  "rightRingDistal",
  "rightLittleProximal",
  "rightLittleIntermediate",
  "rightLittleDistal",
];

// Reusable identity quaternion for stabilizing excessive hips tilt inside clips
const _identityQuat = new THREE.Quaternion();

export interface PlayAnimationOptions {
  loop?: boolean;
  fadeDuration?: number;
  timeScale?: number;
  forceRestart?: boolean;
  onComplete?: () => void;
}

/**
 * Primary VRMA animation engine powered by `aps4398/Aura-Animation` and `@pixiv/three-vrm-animation`.
 *
 * Guarantees:
 * - Single `THREE.AnimationMixer` updated once per frame inside AURA's existing RAF loop.
 * - Deterministic 1-to-1 trigger mapping (Wave, Peace, Sad, Angry, Surprised, Thinking, LookAround, Goodbye).
 * - Clean action stopping/fading so previous clamped LoopOnce actions never stick or block new clips.
 * - Preloads core required clips first, then all remaining clips so every button responds immediately.
 * - Exposes accurate live playback diagnostics and error reporting for the Animation Debug Panel.
 */
export class AuraAnimationManager {
  private vrm: VRM | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private loader = new GLTFLoader();
  private repoSettings: AuraAnimationRepoSettings = DEFAULT_AURA_ANIM_CONFIG;
  private settingsLoaded = false;

  private rawAnimations = new Map<string, VRMAnimation>();
  private clipCache = new Map<string, THREE.AnimationClip>();
  private clipHasHipsTrack = new Map<string, boolean>();
  private pendingLoads = new Map<string, Promise<THREE.AnimationClip | null>>();
  private failedClips = new Set<string>();
  private actions = new Map<string, THREE.AnimationAction>();

  // Pre-allocated bone quaternion snapshot buffers (zero per-frame allocations)
  private procSnapshot = new Map<VRMHumanBoneName, THREE.Quaternion>();
  private vrmaSnapshot = new Map<VRMHumanBoneName, THREE.Quaternion>();

  private activeAction: THREE.AnimationAction | null = null;
  private activeClipPath: string | null = null;
  private activeActionLoop = false;
  private currentBehavior: AnimationBehaviorState = "IDLE";
  private lastEmotionKey: string | null = null;

  private clipBlend = 0; // 0 = pure procedural hands-down, 1 = full active VRMA upper-body pose
  private targetClipBlend = 0;
  private isOneShotActive = false;
  private oneShotRemaining = 0;
  private isPaused = false;
  private isManualHold = false;
  private loadingStatus: AnimationLoadingStatus = "idle";
  private lastError: string | null = null;

  private attachGeneration = 0;
  private playRequestId = 0;
  private onOneShotFinished: (() => void) | null = null;

  private handleMixerFinished = (e: { action: THREE.AnimationAction }): void => {
    if (e.action === this.activeAction && this.isOneShotActive) {
      this.isOneShotActive = false;
      this.isManualHold = false;
      this.oneShotRemaining = 0;
      this.targetClipBlend = 0;
      const cb = this.onOneShotFinished;
      this.onOneShotFinished = null;
      cb?.();
    }
  };

  constructor() {
    this.loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  }

  public getRepoSettings(): AuraAnimationRepoSettings {
    return this.repoSettings;
  }

  public isClipReadyOrPending(relPath: string): boolean {
    const p = normalizeClipPath(relPath);
    return this.clipCache.has(p) || this.pendingLoads.has(p);
  }

  public getStatus(): AuraAnimationStatusSnapshot {
    const shortName = this.activeClipPath
      ? this.activeClipPath.replace(/^animations\//, "")
      : null;

    let playbackStatus: AnimationPlaybackStatus = "idle";
    if (this.isPaused) {
      playbackStatus = "paused";
    } else if (this.pendingLoads.size > 0 && this.targetClipBlend > 0 && this.clipBlend < 0.05) {
      playbackStatus = "loading";
    } else if (this.clipBlend > 0.04 && this.targetClipBlend > 0.5 && shortName) {
      playbackStatus = "playing";
    } else if (this.clipBlend > 0.02 && this.targetClipBlend === 0) {
      playbackStatus = "blending_out";
    }

    const activeClipObj = this.activeClipPath ? this.clipCache.get(this.activeClipPath) : null;

    return {
      behaviorState: this.currentBehavior,
      activeMode: (this.clipBlend > 0.03 || this.targetClipBlend > 0.5) && shortName ? "vrma" : "procedural",
      activeClip: shortName,
      activeAction: this.activeAction ? this.activeAction.getClip().name.replace(/^animations\//, "") : null,
      activeActionTime: this.activeAction ? Number(this.activeAction.time.toFixed(2)) : 0,
      activeActionDuration: activeClipObj ? Number(activeClipObj.duration.toFixed(2)) : 0,
      activeActionLoop: this.activeActionLoop,
      blendWeight: Number(this.clipBlend.toFixed(3)),
      loadedClipCount: this.clipCache.size,
      failedClipCount: this.failedClips.size,
      totalCatalogClips: ALL_AURA_ANIMATION_CLIPS.length,
      loadingStatus: this.loadingStatus,
      playbackStatus,
      isOneShotActive: this.isOneShotActive,
      lastError: this.lastError,
      loadedClips: Array.from(this.clipCache.keys()).map((k) => k.replace(/^animations\//, "")).sort(),
      failedClips: Array.from(this.failedClips.values()).map((k) => k.replace(/^animations\//, "")).sort(),
    };
  }

  public async attach(vrm: VRM | null): Promise<void> {
    this.disposeMixer();
    this.attachGeneration += 1;
    this.playRequestId += 1;
    const gen = this.attachGeneration;

    this.vrm = vrm;
    this.clipCache.clear();
    this.clipHasHipsTrack.clear();
    this.failedClips.clear();
    this.actions.clear();
    this.procSnapshot.clear();
    this.vrmaSnapshot.clear();
    this.activeAction = null;
    this.activeClipPath = null;
    this.activeActionLoop = false;
    this.clipBlend = 0;
    this.targetClipBlend = 0;
    this.isOneShotActive = false;
    this.isManualHold = false;
    this.oneShotRemaining = 0;
    this.currentBehavior = "IDLE";
    this.lastEmotionKey = null;
    this.lastError = null;
    this.onOneShotFinished = null;

    if (!vrm) {
      this.loadingStatus = "idle";
      return;
    }

    this.loadingStatus = "loading";

    // Pre-allocate snapshot quaternions for every present upper-body bone
    if (vrm.humanoid) {
      for (const bone of BLENDED_BONES) {
        if (vrm.humanoid.getNormalizedBoneNode(bone)) {
          this.procSnapshot.set(bone, new THREE.Quaternion());
          this.vrmaSnapshot.set(bone, new THREE.Quaternion());
        }
      }
    }

    this.mixer = new THREE.AnimationMixer(vrm.scene);
    this.mixer.addEventListener("finished", this.handleMixerFinished);

    if (!this.settingsLoaded) {
      this.repoSettings = await loadAuraAnimRepoSettings();
      this.settingsLoaded = true;
      if (gen !== this.attachGeneration) return;
    }

    // 1. Preload all 9 core required clips first so Wave/Happy/Sad/Angry/Surprised/Thinking/Confused/Goodbye respond instantly
    await Promise.allSettled(CORE_PRELOAD_CLIPS.map((p) => this.loadClip(p)));
    if (gen !== this.attachGeneration) return;

    // 2. Quietly preload remaining catalog clips so 19/19 are verified ready in the debug panel
    const remaining = ALL_AURA_ANIMATION_CLIPS.filter((p) => !CORE_PRELOAD_CLIPS.includes(p));
    await Promise.allSettled(remaining.map((p) => this.loadClip(p)));
    if (gen !== this.attachGeneration) return;

    if (this.clipCache.size === ALL_AURA_ANIMATION_CLIPS.length) {
      this.loadingStatus = "ready";
    } else if (this.clipCache.size > 0) {
      this.loadingStatus = "partial";
    } else {
      this.loadingStatus = "error";
    }
  }

  private async fetchRawAnimation(relPath: string): Promise<VRMAnimation | null> {
    const cached = this.rawAnimations.get(relPath);
    if (cached) return cached;

    const url = resolveAuraAnimUrl(relPath);
    try {
      const gltf = await this.loader.loadAsync(url);
      const vrmAnimations = gltf.userData.vrmAnimations as VRMAnimation[] | undefined;
      const vrmAnim = vrmAnimations?.[0];
      if (!vrmAnim) {
        const msg = `No VRMA animation data inside ${relPath}`;
        this.lastError = msg;
        this.failedClips.add(relPath);
        console.error(`[AURA] ${msg}`);
        return null;
      }
      this.rawAnimations.set(relPath, vrmAnim);
      return vrmAnim;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const msg = `Failed to load ${relPath}: ${detail}`;
      this.lastError = msg;
      this.failedClips.add(relPath);
      console.error(`[AURA] ${msg}`, err);
      return null;
    }
  }

  public async loadClip(nameOrPath: string): Promise<THREE.AnimationClip | null> {
    const relPath = normalizeClipPath(nameOrPath);
    if (!this.vrm?.humanoid) {
      this.lastError = "Cannot load animation before VRM humanoid is attached.";
      return null;
    }
    const cached = this.clipCache.get(relPath);
    if (cached) return cached;

    const existing = this.pendingLoads.get(relPath);
    if (existing) return existing;

    const targetVrm = this.vrm;
    const task = (async () => {
      const vrmAnim = await this.fetchRawAnimation(relPath);
      if (!vrmAnim || this.vrm !== targetVrm || !targetVrm.humanoid) {
        return null;
      }

      try {
        const metaVersion: "0" | "1" = targetVrm.meta?.metaVersion === "1" ? "1" : "0";
        const tracks = createVRMAnimationHumanoidTracks(
          vrmAnim,
          targetVrm.humanoid,
          metaVersion
        );

        const keyframeTracks: THREE.KeyframeTrack[] = [];
        let maxDuration = 0;
        let hasHips = false;

        // Upper-body + spine/head/arm/hand/finger rotations ONLY.
        // Intentionally omits `hips` translation tracks and lower-body leg/foot tracks
        // so the avatar remains solidly centered and planted flat on the emitter dais.
        for (const [boneName, track] of tracks.rotation) {
          if (LOWER_BODY_GROUNDED_BONES.has(boneName)) continue;
          if (PROCEDURAL_PRIORITY_BONES.has(boneName)) continue;
          if (boneName === "hips") hasHips = true;
          keyframeTracks.push(track);
          const end = track.times[track.times.length - 1] ?? 0;
          if (end > maxDuration) maxDuration = end;
        }

        if (keyframeTracks.length === 0) {
          const msg = `Animation ${relPath} produced 0 valid upper-body humanoid tracks.`;
          this.lastError = msg;
          this.failedClips.add(relPath);
          console.error(`[AURA] ${msg}`);
          return null;
        }

        const clip = new THREE.AnimationClip(relPath, Math.max(0.05, maxDuration), keyframeTracks);
        this.clipCache.set(relPath, clip);
        this.clipHasHipsTrack.set(relPath, hasHips);
        this.failedClips.delete(relPath);
        return clip;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        const msg = `Failed to bind tracks for ${relPath}: ${detail}`;
        this.lastError = msg;
        this.failedClips.add(relPath);
        console.error(`[AURA] ${msg}`, err);
        return null;
      }
    })();

    this.pendingLoads.set(relPath, task);
    try {
      return await task;
    } finally {
      this.pendingLoads.delete(relPath);
    }
  }

  private getOrCreateAction(relPath: string, clip: THREE.AnimationClip): THREE.AnimationAction | null {
    if (!this.mixer) return null;
    let action = this.actions.get(relPath);
    if (!action) {
      action = this.mixer.clipAction(clip);
      this.actions.set(relPath, action);
    }
    return action;
  }

  private startAction(relPath: string, clip: THREE.AnimationClip, options: PlayAnimationOptions): boolean {
    if (!this.mixer) {
      this.lastError = "AnimationMixer is not initialized.";
      console.error(`[AURA] ${this.lastError}`);
      return false;
    }

    const nextAction = this.getOrCreateAction(relPath, clip);
    if (!nextAction) return false;

    const loop = options.loop ?? false;
    const fadeDuration = Math.max(0.16, Math.min(0.7, options.fadeDuration ?? 0.28));
    const timeScale = options.timeScale ?? 1.0;

    if (
      this.activeAction === nextAction &&
      loop &&
      !options.forceRestart &&
      !this.isOneShotActive &&
      this.targetClipBlend > 0.5
    ) {
      nextAction.setEffectiveTimeScale(timeScale);
      return true;
    }

    const prevAction = this.activeAction;
    const prevUsable = Boolean(
      prevAction &&
      prevAction !== nextAction &&
      prevAction.enabled &&
      this.clipBlend > 0.05
    );

    // Stop any third stale actions so weights never add up or freeze bones
    for (const [p, act] of this.actions) {
      if (act !== nextAction && (!prevUsable || act !== prevAction)) {
        act.stop();
      } else if (p === relPath && act !== nextAction) {
        act.stop();
      }
    }

    nextAction.enabled = true;
    nextAction.paused = false;
    nextAction.reset();
    nextAction.setEffectiveTimeScale(timeScale);
    nextAction.setEffectiveWeight(1);

    if (loop) {
      nextAction.setLoop(THREE.LoopRepeat, Infinity);
      nextAction.clampWhenFinished = false;
      this.isOneShotActive = false;
      this.oneShotRemaining = 0;
      this.onOneShotFinished = null;
    } else {
      nextAction.setLoop(THREE.LoopOnce, 1);
      nextAction.clampWhenFinished = true;
      this.isOneShotActive = true;
      this.oneShotRemaining = Math.max(0.5, clip.duration / Math.max(0.2, timeScale) + 0.25);
      this.onOneShotFinished = options.onComplete ?? null;
    }

    nextAction.play();

    if (prevUsable && prevAction) {
      prevAction.crossFadeTo(nextAction, fadeDuration, false);
    } else {
      nextAction.fadeIn(Math.min(0.24, fadeDuration));
    }

    this.activeAction = nextAction;
    this.activeClipPath = relPath;
    this.activeActionLoop = loop;
    this.targetClipBlend = 1;
    // Give short clips like Wave.vrma an immediate subtle jump-in so the wave never gets skipped
    if (this.clipBlend < 0.12) {
      this.clipBlend = 0.12;
    }
    return true;
  }

  /**
   * Public API to reliably load (if needed) and play any VRMA animation clip by name or path.
   */
  public async playAnimation(
    nameOrPath: string,
    options: PlayAnimationOptions = {}
  ): Promise<boolean> {
    const relPath = normalizeClipPath(nameOrPath);
    const reqId = ++this.playRequestId;

    const cached = this.clipCache.get(relPath);
    if (cached) {
      return this.startAction(relPath, cached, options);
    }

    const clip = await this.loadClip(relPath);
    if (!clip) {
      return false;
    }
    // Discard stale async requests if a newer animation was requested while loading
    if (reqId !== this.playRequestId) {
      return false;
    }
    return this.startAction(relPath, clip, options);
  }

  /**
   * Explicitly stops any active VRMA clip and smoothly blends back to natural hands-down IDLE.
   */
  public returnToIdle(): void {
    this.playRequestId += 1;
    this.isManualHold = false;
    this.isOneShotActive = false;
    this.oneShotRemaining = 0;
    this.onOneShotFinished = null;
    this.targetClipBlend = 0;
    this.lastEmotionKey = null;
  }

  /**
   * Triggers a clip directly for the Animation Debug Panel (bypasses automatic state suppression
   * until the clip completes or another state takes over).
   */
  public async triggerManualClip(
    nameOrPath: string,
    options: PlayAnimationOptions = {}
  ): Promise<boolean> {
    this.isManualHold = true;
    return this.playAnimation(nameOrPath, {
      forceRestart: true,
      fadeDuration: options.fadeDuration ?? 0.25,
      timeScale: options.timeScale ?? 1.0,
      loop: options.loop ?? false,
      onComplete: () => {
        this.isManualHold = false;
        this.targetClipBlend = 0;
        options.onComplete?.();
      },
    });
  }

  private mapBehavior(state: AssistantState): AnimationBehaviorState {
    switch (state) {
      case "greeting":
        return "GREETING";
      case "listening":
        return "LISTENING";
      case "thinking":
        return "THINKING";
      case "speaking":
        return "SPEAKING";
      case "emotional":
        return "EMOTIONAL";
      default:
        return "IDLE";
    }
  }

  /**
   * Call AFTER `MovementController.update(...)` has written the relaxed hands-down
   * procedural pose to normalized bones. Smoothly blends the active VRMA clip on top
   * with zero allocations and zero bone conflicts.
   */
  public applyBlendedUpdate(
    dt: number,
    state: AssistantState,
    emotionHint: AssistantExpression,
    options: {
      animationEnabled: boolean;
      gesturesEnabled: boolean;
      animationIntensity: number;
    }
  ): void {
    if (!this.vrm?.humanoid || !this.mixer) {
      return;
    }

    this.isPaused = !options.animationEnabled;
    if (!options.animationEnabled) {
      return;
    }

    const nextBehavior = this.mapBehavior(state);
    const speedScale = 0.9 + Math.max(0.2, Math.min(1.4, options.animationIntensity)) * 0.1;

    // One-shot safety timeout
    if (this.isOneShotActive) {
      this.oneShotRemaining -= dt;
      if (this.oneShotRemaining <= 0) {
        this.isOneShotActive = false;
        this.isManualHold = false;
        this.oneShotRemaining = 0;
        this.targetClipBlend = 0;
        const cb = this.onOneShotFinished;
        this.onOneShotFinished = null;
        cb?.();
      }
    }

    // State transition & interruption handling (higher priority states interrupt cleanly)
    const emotionChanged =
      nextBehavior === "EMOTIONAL" && emotionHint !== this.lastEmotionKey;

    if (nextBehavior !== this.currentBehavior || emotionChanged) {
      const prevBehavior = this.currentBehavior;
      this.currentBehavior = nextBehavior;

      // Release manual hold when an unrelated state takes over; avoid double-resetting the clip just started manually
      const expectedClip =
        nextBehavior === "GREETING"
          ? EMOTION_CLIP_MAP.greeting
          : nextBehavior === "THINKING"
          ? EMOTION_CLIP_MAP.thinking
          : nextBehavior === "EMOTIONAL"
          ? EMOTION_CLIP_MAP[emotionHint] ?? null
          : null;
      if (this.isManualHold && prevBehavior !== nextBehavior && expectedClip !== this.activeClipPath) {
        this.isManualHold = false;
      }

      if (this.isManualHold) {
        // Keep manual test action running cleanly
      } else if (!options.gesturesEnabled && (nextBehavior === "GREETING" || nextBehavior === "EMOTIONAL")) {
        // Respect the user's Gestures toggle (expression still plays via ExpressionController)
        this.returnToIdle();
      } else if (nextBehavior === "GREETING") {
        this.lastEmotionKey = "greeting";
        void this.playAnimation("animations/Wave.vrma", {
          loop: false,
          fadeDuration: 0.25,
          timeScale: 1.0,
          forceRestart: true,
          onComplete: () => {
            this.targetClipBlend = 0;
          },
        });
      } else if (nextBehavior === "THINKING") {
        this.lastEmotionKey = "thinking";
        void this.playAnimation("animations/Thinking.vrma", {
          loop: true,
          fadeDuration: 0.35,
          timeScale: 0.95,
          forceRestart: true,
        });
      } else if (nextBehavior === "EMOTIONAL") {
        this.lastEmotionKey = emotionHint;
        const targetClip = EMOTION_CLIP_MAP[emotionHint] ?? null;
        if (!targetClip) {
          this.returnToIdle();
        } else {
          void this.playAnimation(targetClip, {
            loop: false,
            fadeDuration: 0.3,
            timeScale: speedScale,
            forceRestart: true,
            onComplete: () => {
              this.targetClipBlend = 0;
            },
          });
        }
      } else {
        // IDLE, LISTENING, SPEAKING -> return smoothly to relaxed hands-down procedural base
        this.returnToIdle();
      }
    }

    // If user disabled gestures mid-clip, ease smoothly back down
    if (
      !options.gesturesEnabled &&
      !this.isManualHold &&
      (this.currentBehavior === "GREETING" || this.currentBehavior === "EMOTIONAL")
    ) {
      this.targetClipBlend = 0;
    }

    // Fast crisp entry (8.5) so short waves play fully; smooth gentle return to hands-down IDLE (3.6)
    const rate = this.targetClipBlend > this.clipBlend ? 8.5 : 3.6;
    this.clipBlend += (this.targetClipBlend - this.clipBlend) * (1 - Math.exp(-rate * Math.min(dt, 0.1)));

    if (this.clipBlend < 0.002 && this.targetClipBlend === 0) {
      this.clipBlend = 0;
      if (this.activeAction) {
        this.mixer.stopAllAction();
        this.activeAction = null;
        this.activeClipPath = null;
        this.activeActionLoop = false;
      }
      return;
    }

    // 1. Snapshot the clean procedural relaxed hands-down pose
    const h = this.vrm.humanoid;
    for (const [bone, q] of this.procSnapshot) {
      const node = h.getNormalizedBoneNode(bone);
      if (node) q.copy(node.quaternion);
    }

    // 2. Step the single AnimationMixer EVERY frame while blending or playing
    this.mixer.update(dt);

    // 3. Snapshot VRMA pose and blend smoothly over the procedural base (stabilizing hips tilt!)
    const w = Math.max(0, Math.min(1, this.clipBlend));
    const dampenHips = this.activeClipPath
      ? Boolean(this.clipHasHipsTrack.get(this.activeClipPath))
      : false;
    for (const [bone, vrmaQ] of this.vrmaSnapshot) {
      const node = h.getNormalizedBoneNode(bone);
      const procQ = this.procSnapshot.get(bone);
      if (!node || !procQ) continue;

      vrmaQ.copy(node.quaternion);
      if (bone === "hips" && dampenHips) {
        // Dampen excessive hips roll/pitch inside clips so both shoes remain planted flat on the dais
        vrmaQ.slerp(_identityQuat, 0.78);
      }
      // Slerp smoothly between procedural pose (0) and VRMA clip pose (1)
      node.quaternion.copy(procQ).slerp(vrmaQ, w);
    }
  }

  public reset(): void {
    this.playRequestId += 1;
    this.isOneShotActive = false;
    this.isManualHold = false;
    this.oneShotRemaining = 0;
    this.onOneShotFinished = null;
    this.currentBehavior = "IDLE";
    this.lastEmotionKey = null;
    this.targetClipBlend = 0;
    this.clipBlend = 0;
    if (this.mixer) {
      this.mixer.stopAllAction();
    }
    this.activeAction = null;
    this.activeClipPath = null;
    this.activeActionLoop = false;
  }

  private disposeMixer(): void {
    if (this.mixer) {
      this.mixer.removeEventListener("finished", this.handleMixerFinished);
      this.mixer.stopAllAction();
      if (this.vrm) {
        this.mixer.uncacheRoot(this.vrm.scene);
      }
      this.mixer = null;
    }
  }

  public dispose(): void {
    this.attachGeneration += 1;
    this.playRequestId += 1;
    this.disposeMixer();
    this.actions.clear();
    this.clipCache.clear();
    this.clipHasHipsTrack.clear();
    this.failedClips.clear();
    this.rawAnimations.clear();
    this.pendingLoads.clear();
    this.procSnapshot.clear();
    this.vrmaSnapshot.clear();
    this.vrm = null;
  }
}
