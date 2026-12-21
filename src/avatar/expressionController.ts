import { VRM, VRMExpressionPresetName } from "@pixiv/three-vrm";
import {
  AssistantExpression,
  AssistantState,
  LipSyncFrame,
} from "../types/aura";

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * Math.min(dt, 0.1)));
}

/**
 * Drives natural human-like facial expressions, eye blinking, gaze drift,
 * breathing, idle head/shoulder motion, and audio-driven A/I/U/E/O lip sync
 * on any loaded VRM 1.0 or 0.x avatar.
 * Gracefully skips any expression presets missing from the model.
 */
export class VrmExpressionController {
  private vrm: VRM | null = null;
  private available = new Set<string>();

  // Blink state
  private blinkTimer = 2.8;
  private blinkPhase = 0; // 0 = open, 1 = closing, 2 = opening
  private blinkValue = 0;
  private doubleBlinkPending = false;

  // Gaze state
  private gazeTimer = 1.6;
  private targetGazeX = 0;
  private targetGazeY = 0;
  private currentGazeX = 0;
  private currentGazeY = 0;

  // Expression weights
  private happyWeight = 0;
  private relaxedWeight = 0;
  private surprisedWeight = 0;

  // Idle timing
  private elapsed = 0;
  private currentHeadX = 0;
  private currentHeadY = 0;
  private currentHeadZ = 0;

  public attach(vrm: VRM | null): void {
    this.vrm = vrm;
    this.available.clear();
    if (vrm?.expressionManager?.expressionMap) {
      for (const key of Object.keys(vrm.expressionManager.expressionMap)) {
        this.available.add(key);
      }
    }
  }

  private setExpr(name: VRMExpressionPresetName | string, value: number): void {
    if (!this.vrm?.expressionManager) return;
    if (this.available.has(name)) {
      this.vrm.expressionManager.setValue(name, Math.max(0, Math.min(1, value)));
    }
  }

  public update(
    dt: number,
    state: AssistantState,
    expressionHint: AssistantExpression,
    lipSync: LipSyncFrame,
    animationIntensity: number,
    pointerX: number,
    pointerY: number
  ): void {
    if (!this.vrm) return;
    this.elapsed += dt;
    const t = this.elapsed;
    const amp = Math.max(0.15, Math.min(1.5, animationIntensity));

    // --- 1. Natural Randomized Eye Blinking ---
    this.blinkTimer -= dt;
    if (this.blinkPhase === 0 && this.blinkTimer <= 0) {
      this.blinkPhase = 1;
      this.doubleBlinkPending = Math.random() < 0.16;
    }
    if (this.blinkPhase === 1) {
      this.blinkValue = Math.min(1, this.blinkValue + dt * 13);
      if (this.blinkValue >= 1) this.blinkPhase = 2;
    } else if (this.blinkPhase === 2) {
      this.blinkValue = Math.max(0, this.blinkValue - dt * 9);
      if (this.blinkValue <= 0) {
        this.blinkPhase = 0;
        this.blinkTimer = this.doubleBlinkPending
          ? 0.16
          : 2.3 + Math.random() * 3.8;
        this.doubleBlinkPending = false;
      }
    }
    this.setExpr("blink", this.blinkValue);

    // --- 2. Subtle Eye Gaze Drift ---
    this.gazeTimer -= dt;
    if (this.gazeTimer <= 0) {
      this.gazeTimer = 1.4 + Math.random() * 2.8;
      if (state === "thinking") {
        this.targetGazeX = (Math.random() - 0.5) * 0.12 + 0.06;
        this.targetGazeY = 0.08 + Math.random() * 0.05;
      } else {
        this.targetGazeX = (Math.random() - 0.5) * 0.06 + pointerX * 0.08;
        this.targetGazeY = (Math.random() - 0.5) * 0.04 + pointerY * 0.05;
      }
    }
    this.currentGazeX = damp(this.currentGazeX, this.targetGazeX, 6, dt);
    this.currentGazeY = damp(this.currentGazeY, this.targetGazeY, 6, dt);

    const leftEye = this.vrm.humanoid?.getNormalizedBoneNode("leftEye");
    const rightEye = this.vrm.humanoid?.getNormalizedBoneNode("rightEye");
    if (leftEye) {
      leftEye.rotation.y = this.currentGazeX;
      leftEye.rotation.x = -this.currentGazeY;
    }
    if (rightEye) {
      rightEye.rotation.y = this.currentGazeX;
      rightEye.rotation.x = -this.currentGazeY;
    }

    // --- 3. Facial Expression Blending ---
    const targetHappy =
      expressionHint === "happy"
        ? 0.72
        : state === "speaking"
        ? 0.18 + lipSync.volume * 0.14
        : state === "listening"
        ? 0.12
        : 0.06;
    const targetRelaxed =
      expressionHint === "listening" || state === "listening" ? 0.25 : 0.08;
    const targetSurprised = expressionHint === "surprised" ? 0.6 : 0;

    this.happyWeight = damp(this.happyWeight, targetHappy, 5, dt);
    this.relaxedWeight = damp(this.relaxedWeight, targetRelaxed, 4, dt);
    this.surprisedWeight = damp(this.surprisedWeight, targetSurprised, 8, dt);

    this.setExpr("happy", this.happyWeight);
    this.setExpr("relaxed", this.relaxedWeight);
    this.setExpr("surprised", this.surprisedWeight);

    // --- 4. Audio-Driven Lip Sync (A, I, U, E, O) ---
    // Mouth stays closed when silent or when only the user is speaking
    const v = lipSync.isSpeaking ? lipSync.visemes : { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    const mouthScale = 0.92;
    this.setExpr("aa", v.aa * mouthScale);
    this.setExpr("ih", v.ih * mouthScale);
    this.setExpr("ou", v.ou * mouthScale);
    this.setExpr("ee", v.ee * mouthScale);
    this.setExpr("oh", v.oh * mouthScale);

    // --- 5. Breathing, Head Motion & Idle Sway ---
    const humanoid = this.vrm.humanoid;
    if (humanoid) {
      const spine = humanoid.getNormalizedBoneNode("spine");
      const chest = humanoid.getNormalizedBoneNode("chest");
      const neck = humanoid.getNormalizedBoneNode("neck");
      const head = humanoid.getNormalizedBoneNode("head");
      const leftShoulder = humanoid.getNormalizedBoneNode("leftShoulder");
      const rightShoulder = humanoid.getNormalizedBoneNode("rightShoulder");
      const leftUpperArm = humanoid.getNormalizedBoneNode("leftUpperArm");
      const rightUpperArm = humanoid.getNormalizedBoneNode("rightUpperArm");

      // Sinusoidal respiratory motion
      const breath = Math.sin(t * 1.45) * 0.018 * amp;
      if (spine) {
        spine.rotation.x = breath * 0.45;
        spine.rotation.y = Math.sin(t * 0.42) * 0.018 * amp;
      }
      if (chest) {
        chest.rotation.x = breath * 0.7;
      }
      if (leftShoulder) leftShoulder.rotation.z = breath * 0.35;
      if (rightShoulder) rightShoulder.rotation.z = -breath * 0.35;

      // Subtle arm poise reacting gently during speech
      const speakGesture = lipSync.isSpeaking ? lipSync.volume * 0.08 * amp : 0;
      if (leftUpperArm) {
        leftUpperArm.rotation.z = 1.18 - speakGesture * 0.8 + Math.sin(t * 0.9) * 0.015 * amp;
        leftUpperArm.rotation.x = Math.sin(t * 1.7) * speakGesture * 0.6;
      }
      if (rightUpperArm) {
        rightUpperArm.rotation.z = -1.18 + speakGesture * 0.8 - Math.sin(t * 0.85) * 0.015 * amp;
        rightUpperArm.rotation.x = Math.cos(t * 1.6) * speakGesture * 0.6;
      }

      // Natural head orientation based on assistant state + pointer tracking
      let tHeadX = pointerY * 0.09 + Math.sin(t * 0.7) * 0.025 * amp;
      let tHeadY = pointerX * 0.16 + Math.sin(t * 0.48) * 0.04 * amp;
      let tHeadZ = Math.sin(t * 0.36) * 0.028 * amp;

      if (state === "listening") {
        tHeadZ += 0.045 * amp; // attentive slight head tilt
        tHeadX += 0.025 * amp;
      } else if (state === "thinking") {
        tHeadX -= 0.06 * amp;
        tHeadY += 0.08 * amp;
        tHeadZ -= 0.035 * amp;
      } else if (state === "speaking" && lipSync.isSpeaking) {
        tHeadX += Math.sin(t * 5.2) * lipSync.volume * 0.055 * amp;
        tHeadZ += Math.sin(t * 2.1) * lipSync.volume * 0.035 * amp;
      }

      this.currentHeadX = damp(this.currentHeadX, tHeadX, 4.5, dt);
      this.currentHeadY = damp(this.currentHeadY, tHeadY, 4.5, dt);
      this.currentHeadZ = damp(this.currentHeadZ, tHeadZ, 4.5, dt);

      if (neck) {
        neck.rotation.x = this.currentHeadX * 0.38;
        neck.rotation.y = this.currentHeadY * 0.38;
        neck.rotation.z = this.currentHeadZ * 0.35;
      }
      if (head) {
        head.rotation.x = this.currentHeadX * 0.62;
        head.rotation.y = this.currentHeadY * 0.62;
        head.rotation.z = this.currentHeadZ * 0.65;
      }
    }

    this.vrm.update(dt);
  }
}
