import * as THREE from "three";
import { VRM } from "@pixiv/three-vrm";
import {
  AssistantExpression,
  AssistantState,
  LipSyncFrame,
} from "../types/aura";
import { resolveExpressionKey } from "./vrmLoader";

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * Math.min(dt, 0.1)));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

interface MorphBinding {
  mesh: THREE.Mesh;
  index: number;
}

const ARKIT_MICRO_NAMES = [
  "browInnerUp",
  "browOuterUpLeft",
  "browOuterUpRight",
  "browDownLeft",
  "browDownRight",
  "eyeSquintLeft",
  "eyeSquintRight",
  "cheekSquintLeft",
  "cheekSquintRight",
  "eyeWideLeft",
  "eyeWideRight",
  "mouthSmileLeft",
  "mouthSmileRight",
  "mouthFrownLeft",
  "mouthFrownRight",
  "mouthPressLeft",
  "mouthPressRight",
  "mouthFunnel",
  "mouthLeft",
  "noseSneerLeft",
  "noseSneerRight",
  "jawOpen",
] as const;

type ArkitMicroKey = (typeof ARKIT_MICRO_NAMES)[number];

export interface ExpressionDebugInfo {
  activeExpression: string;
  activeWeight: number;
  availablePresets: string[];
  resolvedKeys: Record<string, string | null>;
  weights: {
    happy: number;
    sad: number;
    angry: number;
    surprised: number;
    relaxed: number;
    neutral: number;
    blink: number;
  };
}

/**
 * Natural, clearly visible human facial expression & irregular blinking controller.
 *
 * Uses BOTH:
 * 1. Standard VRM expression presets (resolved dynamically for VRM 0.x & 1.0:
 *    e.g. `happy`/`joy`, `sad`/`sorrow`, `angry`, `relaxed`/`fun`, `neutral`).
 * 2. Direct ARKit facial micro-morphs on the head/lash meshes (layered cleanly AFTER
 *    `vrm.update(dt)`) so emotions without a VRM 0.x preset (`surprised`, `confused`)
 *    and subtle brow/cheek/mouth expressions are unmistakably visible and reset cleanly
 *    back to neutral.
 */
export class ExpressionController {
  private vrm: VRM | null = null;
  private availablePresets: string[] = [];
  private keys: {
    happy: string | null;
    sad: string | null;
    angry: string | null;
    surprised: string | null;
    relaxed: string | null;
    neutral: string | null;
    blink: string | null;
    blinkLeft: string | null;
    blinkRight: string | null;
  } = {
    happy: null,
    sad: null,
    angry: null,
    surprised: null,
    relaxed: null,
    neutral: null,
    blink: null,
    blinkLeft: null,
    blinkRight: null,
  };

  private microBindings: Partial<Record<ArkitMicroKey, MorphBinding[]>> = {};

  // Smoothly blended VRM preset weights
  private wHappy = 0;
  private wSad = 0;
  private wAngry = 0;
  private wSurprised = 0;
  private wRelaxed = 0;
  private wNeutral = 1;

  // Smoothly blended ARKit micro-expression weights (supports asymmetric confused brows!)
  private mBrowInnerUp = 0;
  private mBrowOuterUpLeft = 0;
  private mBrowOuterUpRight = 0;
  private mBrowDownLeft = 0;
  private mBrowDownRight = 0;
  private mEyeSquintLeft = 0;
  private mEyeSquintRight = 0;
  private mEyeWide = 0;
  private mSoftSmile = 0;
  private mMouthFrownLeft = 0;
  private mMouthFrownRight = 0;
  private mMouthPress = 0;
  private mMouthFunnel = 0;
  private mMouthLeft = 0;
  private mNoseSneer = 0;
  private mJawOpen = 0;

  private lastTargetLabel = "neutral";
  private lastSpeaking = false;

  // Natural irregular blink state (with occasional gentle double-blink)
  private blinkTimer = 2.8;
  private blinkPhase: 0 | 1 | 2 = 0; // 0=open, 1=closing, 2=opening
  private blinkValue = 0;
  private blinkHold = 0;
  private doubleBlinkPending = false;
  private elapsed = 0;

  public attach(vrm: VRM | null): void {
    this.vrm = vrm;
    this.microBindings = {};
    this.availablePresets = [];

    const avail = new Set<string>();
    if (vrm?.expressionManager?.expressionMap) {
      for (const k of Object.keys(vrm.expressionManager.expressionMap)) {
        avail.add(k);
      }
    }
    this.availablePresets = Array.from(avail).sort();

    this.keys = {
      happy: resolveExpressionKey(avail, ["happy", "joy"]),
      sad: resolveExpressionKey(avail, ["sad", "sorrow"]),
      angry: resolveExpressionKey(avail, ["angry"]),
      surprised: resolveExpressionKey(avail, ["surprised"]),
      relaxed: resolveExpressionKey(avail, ["relaxed", "fun"]),
      neutral: resolveExpressionKey(avail, ["neutral"]),
      blink: resolveExpressionKey(avail, ["blink"]),
      blinkLeft: resolveExpressionKey(avail, ["blinkLeft", "blink_l"]),
      blinkRight: resolveExpressionKey(avail, ["blinkRight", "blink_r"]),
    };

    // Inspect actual mesh morphTargetDictionary for ARKit facial expressions
    if (vrm) {
      const targetSet = new Set<string>(ARKIT_MICRO_NAMES);
      vrm.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) {
          return;
        }
        // Apply brow/eye/cheek/mouth morphs to head & eyelash meshes (never inner teeth meshes directly except jaw)
        const isTeeth = /teeth/i.test(mesh.name);
        for (const [morphName, index] of Object.entries(mesh.morphTargetDictionary)) {
          if (!targetSet.has(morphName)) continue;
          if (isTeeth && morphName !== "jawOpen") continue;
          const key = morphName as ArkitMicroKey;
          if (!this.microBindings[key]) {
            this.microBindings[key] = [];
          }
          this.microBindings[key]!.push({ mesh, index });
        }
      });
    }

    this.resetWeights();
  }

  public getDebugInfo(): ExpressionDebugInfo {
    let activeExpression = this.lastTargetLabel;
    let activeWeight = 1;
    if (this.lastTargetLabel === "happy" || this.lastTargetLabel === "greeting" || this.lastTargetLabel === "goodbye") {
      activeWeight = Math.max(this.wHappy, this.mSoftSmile);
    } else if (this.lastTargetLabel === "sad" || this.lastTargetLabel === "concerned") {
      activeWeight = Math.max(this.wSad, this.mMouthFrownLeft);
    } else if (this.lastTargetLabel === "angry") {
      activeWeight = Math.max(this.wAngry, this.mBrowDownLeft);
    } else if (this.lastTargetLabel === "surprised") {
      activeWeight = Math.max(this.wSurprised, this.mEyeWide, this.mBrowOuterUpLeft);
    } else if (this.lastTargetLabel === "confused") {
      activeWeight = Math.max(this.mBrowDownLeft, this.mBrowOuterUpRight);
    } else if (this.lastTargetLabel === "thinking") {
      activeWeight = Math.max(this.mBrowDownLeft, this.mEyeSquintLeft);
    } else {
      activeExpression = "neutral";
      activeWeight = this.wNeutral;
    }

    return {
      activeExpression,
      activeWeight: Number(activeWeight.toFixed(2)),
      availablePresets: this.availablePresets,
      resolvedKeys: { ...this.keys },
      weights: {
        happy: Number(this.wHappy.toFixed(2)),
        sad: Number(this.wSad.toFixed(2)),
        angry: Number(this.wAngry.toFixed(2)),
        surprised: Number(this.wSurprised.toFixed(2)),
        relaxed: Number(this.wRelaxed.toFixed(2)),
        neutral: Number(this.wNeutral.toFixed(2)),
        blink: Number(this.blinkValue.toFixed(2)),
      },
    };
  }

  public resetWeights(): void {
    this.wHappy = 0;
    this.wSad = 0;
    this.wAngry = 0;
    this.wSurprised = 0;
    this.wRelaxed = 0;
    this.wNeutral = 1;
    this.mBrowInnerUp = 0;
    this.mBrowOuterUpLeft = 0;
    this.mBrowOuterUpRight = 0;
    this.mBrowDownLeft = 0;
    this.mBrowDownRight = 0;
    this.mEyeSquintLeft = 0;
    this.mEyeSquintRight = 0;
    this.mEyeWide = 0;
    this.mSoftSmile = 0;
    this.mMouthFrownLeft = 0;
    this.mMouthFrownRight = 0;
    this.mMouthPress = 0;
    this.mMouthFunnel = 0;
    this.mMouthLeft = 0;
    this.mNoseSneer = 0;
    this.mJawOpen = 0;
    this.blinkValue = 0;
    this.blinkPhase = 0;
    this.blinkHold = 0;
    this.doubleBlinkPending = false;
    this.lastTargetLabel = "neutral";
    this.applyWeights();
    this.applyMicroMorphs();
  }

  private setExpr(key: string | null, value: number): void {
    if (!key || !this.vrm?.expressionManager) return;
    this.vrm.expressionManager.setValue(key, clamp01(value));
  }

  private setMicro(key: ArkitMicroKey, value: number, additiveMax = false): void {
    const bindings = this.microBindings[key];
    if (!bindings) return;
    const v = clamp01(value);
    for (const b of bindings) {
      if (b.mesh.morphTargetInfluences && b.index < b.mesh.morphTargetInfluences.length) {
        b.mesh.morphTargetInfluences[b.index] = additiveMax
          ? Math.max(b.mesh.morphTargetInfluences[b.index], v)
          : v;
      }
    }
  }

  private applyWeights(): void {
    this.setExpr(this.keys.happy, this.wHappy);
    this.setExpr(this.keys.sad, this.wSad);
    this.setExpr(this.keys.angry, this.wAngry);
    this.setExpr(this.keys.surprised, this.wSurprised);
    this.setExpr(this.keys.relaxed, this.wRelaxed);
    this.setExpr(this.keys.neutral, this.wNeutral);

    if (this.keys.blink) {
      this.setExpr(this.keys.blink, this.blinkValue);
    } else {
      this.setExpr(this.keys.blinkLeft, this.blinkValue);
      this.setExpr(this.keys.blinkRight, this.blinkValue);
    }
  }

  /**
   * Applied AFTER `vrm.update(dt)` so ARKit facial expressions (including `surprised`,
   * asymmetric `confused`, brow motion, cheek squints, frowns) layer cleanly on top of
   * VRMExpressionManager without fighting or being wiped back to 0.
   */
  public applyMicroMorphs(): void {
    if (!this.vrm) return;

    // Brow controls: browOuterUp is not bound by VRM 0.x presets so overwrite directly
    this.setMicro("browInnerUp", this.mBrowInnerUp, true);
    this.setMicro("browOuterUpLeft", this.mBrowOuterUpLeft, false);
    this.setMicro("browOuterUpRight", this.mBrowOuterUpRight, false);
    this.setMicro("browDownLeft", this.mBrowDownLeft, true);
    this.setMicro("browDownRight", this.mBrowDownRight, true);

    // Prevent squint/wide conflicts during blink closure
    const openFactor = clamp01(1 - this.blinkValue * 1.15);
    this.setMicro("eyeSquintLeft", this.mEyeSquintLeft * openFactor, true);
    this.setMicro("eyeSquintRight", this.mEyeSquintRight * openFactor, true);
    this.setMicro("cheekSquintLeft", this.mEyeSquintLeft * 0.85 * openFactor, true);
    this.setMicro("cheekSquintRight", this.mEyeSquintRight * 0.85 * openFactor, true);
    this.setMicro("eyeWideLeft", this.mEyeWide * openFactor, false);
    this.setMicro("eyeWideRight", this.mEyeWide * openFactor, false);

    // Mouth expression micro-morphs (preserve VRM preset smile/frown when stronger)
    this.setMicro("mouthSmileLeft", this.mSoftSmile, true);
    this.setMicro("mouthSmileRight", this.mSoftSmile, true);
    this.setMicro("mouthFrownLeft", this.mMouthFrownLeft, true);
    this.setMicro("mouthFrownRight", this.mMouthFrownRight, true);
    this.setMicro("mouthPressLeft", this.mMouthPress, false);
    this.setMicro("mouthPressRight", this.mMouthPress, false);
    this.setMicro("mouthLeft", this.mMouthLeft, false);
    this.setMicro("noseSneerLeft", this.mNoseSneer, false);
    this.setMicro("noseSneerRight", this.mNoseSneer, false);

    // Never fight active speech lip-sync with emotion jaw/funnel morphs.
    // Overwrite directly (additiveMax=false) so jawOpen cleanly closes after Surprised!
    if (!this.lastSpeaking) {
      this.setMicro("jawOpen", this.mJawOpen, false);
      this.setMicro("mouthFunnel", this.mMouthFunnel, false);
    }
  }

  public update(
    dt: number,
    state: AssistantState,
    emotionHint: AssistantExpression,
    lipSync: LipSyncFrame,
    autoBlinkEnabled: boolean
  ): void {
    if (!this.vrm?.expressionManager) return;
    this.elapsed += dt;
    this.lastSpeaking = lipSync.isSpeaking;

    // 1. Irregular natural blinking (respects autoBlinkEnabled toggle)
    if (autoBlinkEnabled) {
      this.blinkTimer -= dt;
      if (this.blinkPhase === 0 && this.blinkTimer <= 0) {
        this.blinkPhase = 1;
        this.doubleBlinkPending = Math.random() < 0.16;
      }
      if (this.blinkPhase === 1) {
        this.blinkValue = Math.min(1, this.blinkValue + dt * 15.5);
        if (this.blinkValue >= 1) {
          this.blinkHold = 0.04;
          this.blinkPhase = 2;
        }
      } else if (this.blinkPhase === 2) {
        if (this.blinkHold > 0) {
          this.blinkHold -= dt;
        } else {
          this.blinkValue = Math.max(0, this.blinkValue - dt * 10.2);
          if (this.blinkValue <= 0) {
            this.blinkPhase = 0;
            this.blinkTimer = this.doubleBlinkPending
              ? 0.16
              : 2.8 + Math.random() * 4.4;
            this.doubleBlinkPending = false;
          }
        }
      }
    } else {
      this.blinkValue = damp(this.blinkValue, 0, 12, dt);
      this.blinkPhase = 0;
    }

    // 2. Clearly visible, expressive emotion targets (resetting all inactive targets to 0)
    let tHappy = 0;
    let tSad = 0;
    let tAngry = 0;
    let tSurprised = 0;
    let tRelaxed = 0;

    let tBrowInner = 0;
    let tBrowOuterL = 0;
    let tBrowOuterR = 0;
    let tBrowDownL = 0;
    let tBrowDownR = 0;
    let tSquintL = 0;
    let tSquintR = 0;
    let tWide = 0;
    let tSoftSmile = 0;
    let tFrownL = 0;
    let tFrownR = 0;
    let tPress = 0;
    let tFunnel = 0;
    let tMouthLeft = 0;
    let tSneer = 0;
    let tJaw = 0;

    const speakingEnergy = lipSync.isSpeaking ? lipSync.volume : 0;
    const speechBrow = state === "speaking" ? Math.min(0.18, speakingEnergy * 0.25) : 0;

    if (state === "error") {
      this.lastTargetLabel = "neutral";
      tBrowInner = 0.12;
    } else if (state === "greeting") {
      // Warm friendly smile while waving
      this.lastTargetLabel = "greeting";
      tHappy = 0.90;
      tRelaxed = 0.22;
      tSquintL = 0.34;
      tSquintR = 0.34;
      tBrowOuterL = 0.18;
      tBrowOuterR = 0.18;
      tJaw = 0;
    } else if (emotionHint === "goodbye") {
      this.lastTargetLabel = "goodbye";
      tHappy = 0.78;
      tRelaxed = 0.24;
      tSquintL = 0.28;
      tSquintR = 0.28;
      tBrowOuterL = 0.12;
      tBrowOuterR = 0.12;
    } else if (emotionHint === "happy") {
      this.lastTargetLabel = "happy";
      const strong = state === "emotional";
      tHappy = strong ? 0.94 : state === "speaking" ? 0.62 + speakingEnergy * 0.1 : 0.72;
      tRelaxed = strong ? 0.25 : 0.16;
      tSquintL = strong ? 0.36 : 0.24;
      tSquintR = strong ? 0.36 : 0.24;
      tBrowOuterL = strong ? 0.18 : 0.10 + speechBrow * 0.5;
      tBrowOuterR = strong ? 0.18 : 0.10 + speechBrow * 0.5;
      tJaw = 0;
    } else if (emotionHint === "sad") {
      this.lastTargetLabel = "sad";
      tSad = state === "emotional" ? 0.92 : 0.72;
      tBrowInner = state === "emotional" ? 0.88 : 0.64;
      tFrownL = state === "emotional" ? 0.78 : 0.52;
      tFrownR = state === "emotional" ? 0.78 : 0.52;
      tSquintL = 0.20;
      tSquintR = 0.20;
    } else if (emotionHint === "angry") {
      this.lastTargetLabel = "angry";
      tAngry = state === "emotional" ? 0.95 : 0.72;
      tBrowDownL = state === "emotional" ? 0.88 : 0.64;
      tBrowDownR = state === "emotional" ? 0.88 : 0.64;
      tFrownL = state === "emotional" ? 0.52 : 0.36;
      tFrownR = state === "emotional" ? 0.52 : 0.36;
      tPress = state === "emotional" ? 0.36 : 0.24;
      tSneer = state === "emotional" ? 0.40 : 0.26;
    } else if (emotionHint === "surprised") {
      this.lastTargetLabel = "surprised";
      // aura.vrm lacks a VRM 0.x surprised preset; drive full ARKit surprise morphs directly
      tSurprised = this.keys.surprised ? (state === "emotional" ? 0.92 : 0.72) : 0;
      tWide = state === "emotional" ? 0.86 : 0.64;
      tBrowInner = state === "emotional" ? 0.88 : 0.62;
      tBrowOuterL = state === "emotional" ? 0.86 : 0.60;
      tBrowOuterR = state === "emotional" ? 0.86 : 0.60;
      tJaw = state === "emotional" ? 0.42 : 0.26;
      tFunnel = state === "emotional" ? 0.28 : 0.16;
    } else if (emotionHint === "confused") {
      this.lastTargetLabel = "confused";
      // Distinct asymmetric puzzled brow & mouth
      tBrowDownL = state === "emotional" ? 0.78 : 0.55;
      tBrowOuterR = state === "emotional" ? 0.82 : 0.58;
      tBrowInner = 0.40;
      tSquintL = 0.36;
      tFrownL = 0.32;
      tMouthLeft = 0.26;
    } else if (emotionHint === "concerned") {
      this.lastTargetLabel = "concerned";
      tSad = state === "emotional" ? 0.62 : 0.44;
      tBrowInner = state === "emotional" ? 0.78 : 0.54;
      tFrownL = 0.32;
      tFrownR = 0.32;
      tSquintL = 0.18;
      tSquintR = 0.18;
    } else if (state === "listening") {
      this.lastTargetLabel = "listening";
      tSoftSmile = 0.10;
      tBrowOuterL = 0.10;
      tBrowOuterR = 0.10;
      tBrowInner = 0.08;
    } else if (state === "thinking") {
      this.lastTargetLabel = "thinking";
      tBrowDownL = 0.28;
      tBrowDownR = 0.22;
      tBrowInner = 0.22;
      tSquintL = 0.18;
      tSquintR = 0.18;
    } else if (state === "speaking") {
      this.lastTargetLabel = "speaking";
      tSoftSmile = 0.10 + speakingEnergy * 0.08;
      tRelaxed = 0.12;
      tBrowInner = speechBrow * 0.7;
      tBrowOuterL = speechBrow * 0.8;
      tBrowOuterR = speechBrow * 0.8;
    } else {
      // IDLE: calm, natural neutral resting face
      this.lastTargetLabel = "neutral";
      const micro = 0.5 + 0.5 * Math.sin(this.elapsed * 0.38);
      tSoftSmile = emotionHint === "relaxed" ? 0.12 : 0;
      tBrowOuterL = micro * 0.025;
      tBrowOuterR = micro * 0.025;
    }

    // 3. Responsive, smooth damped transitions (~0.35s)
    const rate = 6.4;
    this.wHappy = damp(this.wHappy, tHappy, rate, dt);
    this.wSad = damp(this.wSad, tSad, rate, dt);
    this.wAngry = damp(this.wAngry, tAngry, rate, dt);
    this.wSurprised = damp(this.wSurprised, tSurprised, 7.2, dt);
    this.wRelaxed = damp(this.wRelaxed, tRelaxed, rate, dt);

    const activeSum =
      this.wHappy + this.wSad + this.wAngry + this.wSurprised + this.wRelaxed;
    const tNeutral = clamp01(1 - activeSum);
    this.wNeutral = damp(this.wNeutral, tNeutral, rate, dt);

    this.mBrowInnerUp = damp(this.mBrowInnerUp, tBrowInner, rate, dt);
    this.mBrowOuterUpLeft = damp(this.mBrowOuterUpLeft, tBrowOuterL, rate, dt);
    this.mBrowOuterUpRight = damp(this.mBrowOuterUpRight, tBrowOuterR, rate, dt);
    this.mBrowDownLeft = damp(this.mBrowDownLeft, tBrowDownL, rate, dt);
    this.mBrowDownRight = damp(this.mBrowDownRight, tBrowDownR, rate, dt);
    this.mEyeSquintLeft = damp(this.mEyeSquintLeft, tSquintL, rate, dt);
    this.mEyeSquintRight = damp(this.mEyeSquintRight, tSquintR, rate, dt);
    this.mEyeWide = damp(this.mEyeWide, tWide, 7.5, dt);
    this.mSoftSmile = damp(this.mSoftSmile, tSoftSmile, rate, dt);
    this.mMouthFrownLeft = damp(this.mMouthFrownLeft, tFrownL, rate, dt);
    this.mMouthFrownRight = damp(this.mMouthFrownRight, tFrownR, rate, dt);
    this.mMouthPress = damp(this.mMouthPress, tPress, rate, dt);
    this.mMouthFunnel = damp(this.mMouthFunnel, tFunnel, rate, dt);
    this.mMouthLeft = damp(this.mMouthLeft, tMouthLeft, rate, dt);
    this.mNoseSneer = damp(this.mNoseSneer, tSneer, rate, dt);
    this.mJawOpen = damp(this.mJawOpen, tJaw, 7.5, dt);

    this.applyWeights();
  }
}
