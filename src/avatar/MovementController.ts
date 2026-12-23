import * as THREE from "three";
import { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import {
  AssistantExpression,
  AssistantState,
  LipSyncFrame,
} from "../types/aura";
import {
  VrmOrientationInfo,
  applyRelaxedStandingPose,
  detectVrmOrientation,
  resolveExpressionKey,
} from "./vrmLoader";

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * Math.min(dt, 0.1)));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

const FINGER_NAMES = ["Index", "Middle", "Ring", "Little"] as const;

// Reusable scratch objects to prevent per-frame allocations
const _targetEuler = new THREE.Euler(0, 0, 0, "XYZ");
const _targetQuat = new THREE.Quaternion();

function slerpBoneEuler(
  bone: THREE.Object3D | null,
  x: number,
  y: number,
  z: number,
  lambda: number,
  dt: number
): void {
  if (!bone) return;
  _targetEuler.set(x, y, z, "XYZ");
  _targetQuat.setFromEuler(_targetEuler);
  const alpha = 1 - Math.exp(-lambda * Math.min(dt, 0.1));
  bone.quaternion.slerp(_targetQuat, alpha);
}

/**
 * Natural human procedural movement controller for VRM 0.x & 1.0 avatars.
 *
 * Automatically inspects the loaded model's rest pose (`armLeftDirX`, `frontDirZ`)
 * so that:
 * - Both arms ALWAYS hang naturally DOWN beside the hips/upper thighs (no T-pose / A-pose / raised hands).
 * - Fingers curl gently INWARD toward the palm (never hyperextended backward).
 * - Head pitch, nodding, breathing, eye gaze, and forward arm swing respect the exact bone axes.
 * - Uses smooth quaternion slerp interpolation and anatomical joint limits.
 * - Idle motion is calm, layered, and non-repetitive; speaking keeps hands mostly relaxed and down.
 */
export class MovementController {
  private vrm: VRM | null = null;
  private orientation: VrmOrientationInfo = {
    armLeftDirX: -1,
    frontDirZ: -1,
    fingerCurlSignLeft: 1,
    fingerCurlSignRight: -1,
  };
  private elapsed = 0;

  // Look expression fallback keys (in case eye bones are absent)
  private lookUpKey: string | null = null;
  private lookDownKey: string | null = null;
  private lookLeftKey: string | null = null;
  private lookRightKey: string | null = null;

  // Coordinated head & gaze timers (avoid robotic constant motion)
  private gazeX = 0;
  private gazeY = 0;
  private targetGazeX = 0;
  private targetGazeY = 0;
  private gazeTimer = 2.6;
  private gazeAwayActive = false;

  // Occasional gentle head tilt / nod / posture shift
  private nodTimer = 4.2;
  private nodElapsed = -1;
  private nodDuration = 0.72;
  private idleTiltTimer = 5.5;
  private idleTiltTarget = 0;
  private postureShiftTimer = 7.5;
  private postureShiftTarget = 0;
  private postureShift = 0;

  // Occasional calm conversational gesture bursts (hands stay mostly down!)
  private gestureCooldown = 1.8;
  private gestureTimer = 0;
  private gestureActiveSide: "left" | "right" | "both" = "right";
  private gestureStrength = 0;

  // Smooth target bone scalars
  private headX = 0;
  private headY = 0;
  private headZ = 0;
  private swayOffset = 0;

  // Smooth blend for one-shot procedural GREETING right-hand wave (returns to relaxed hands-down IDLE)
  private waveBlend = 0;
  private wavePhase = 0;

  // Track smoothed arm values for clean return to relaxed rest pose
  private restArmAngle = 1.40; // ~80° down from T-pose (hands ~4-5cm outside hips/thighs)

  public attach(vrm: VRM | null, orientation?: VrmOrientationInfo): void {
    this.vrm = vrm;
    if (vrm) {
      this.orientation = orientation ?? detectVrmOrientation(vrm);
    }

    const avail = new Set<string>();
    if (vrm?.expressionManager?.expressionMap) {
      for (const k of Object.keys(vrm.expressionManager.expressionMap)) {
        avail.add(k);
      }
    }
    this.lookUpKey = resolveExpressionKey(avail, ["lookUp", "lookup"]);
    this.lookDownKey = resolveExpressionKey(avail, ["lookDown", "lookdown"]);
    this.lookLeftKey = resolveExpressionKey(avail, ["lookLeft", "lookleft"]);
    this.lookRightKey = resolveExpressionKey(avail, ["lookRight", "lookright"]);

    this.resetPose();
  }

  public resetPose(): void {
    this.headX = 0;
    this.headY = 0;
    this.headZ = 0;
    this.gazeX = 0;
    this.gazeY = 0;
    this.targetGazeX = 0;
    this.targetGazeY = 0;
    this.swayOffset = 0;
    this.postureShift = 0;
    this.postureShiftTarget = 0;
    this.gestureStrength = 0;
    this.gestureTimer = 0;
    this.waveBlend = 0;
    this.wavePhase = 0;
    this.nodElapsed = -1;

    if (!this.vrm?.humanoid) return;
    const h = this.vrm.humanoid;
    h.getNormalizedBoneNode("head")?.rotation.set(0, 0, 0);
    h.getNormalizedBoneNode("neck")?.rotation.set(0, 0, 0);
    h.getNormalizedBoneNode("spine")?.rotation.set(0, 0, 0);
    h.getNormalizedBoneNode("chest")?.rotation.set(0, 0, 0);
    h.getNormalizedBoneNode("upperChest")?.rotation.set(0, 0, 0);
    h.getNormalizedBoneNode("hips")?.rotation.set(0, 0, 0);
    h.getNormalizedBoneNode("leftEye")?.rotation.set(0, 0, 0);
    h.getNormalizedBoneNode("rightEye")?.rotation.set(0, 0, 0);

    applyRelaxedStandingPose(this.vrm, this.orientation);
  }

  private getBone(name: VRMHumanBoneName): THREE.Object3D | null {
    return this.vrm?.humanoid?.getNormalizedBoneNode(name) ?? null;
  }

  private updateFingers(
    dt: number,
    leftEnergy: number,
    rightEnergy: number
  ): void {
    const sides = [
      {
        side: "left" as const,
        curlSign: this.orientation.fingerCurlSignLeft,
        energy: leftEnergy,
      },
      {
        side: "right" as const,
        curlSign: this.orientation.fingerCurlSignRight,
        energy: rightEnergy,
      },
    ];

    for (const { side, curlSign, energy } of sides) {
      // Slightly uncurl fingers during a subtle gesture; always keep gentle natural curve
      const relaxFactor = clamp(1 - energy * 0.38, 0.58, 1.0);
      for (let i = 0; i < FINGER_NAMES.length; i++) {
        const finger = FINGER_NAMES[i];
        const base = (0.16 + i * 0.045) * relaxFactor;
        slerpBoneEuler(
          this.getBone(`${side}${finger}Proximal` as VRMHumanBoneName),
          0,
          0,
          curlSign * base,
          6.0,
          dt
        );
        slerpBoneEuler(
          this.getBone(`${side}${finger}Intermediate` as VRMHumanBoneName),
          0,
          0,
          curlSign * (base * 1.2),
          6.0,
          dt
        );
        slerpBoneEuler(
          this.getBone(`${side}${finger}Distal` as VRMHumanBoneName),
          0,
          0,
          curlSign * (base * 0.7),
          6.0,
          dt
        );
      }

      const thumbP = this.getBone(`${side}ThumbProximal` as VRMHumanBoneName);
      const thumbI = this.getBone(`${side}ThumbIntermediate` as VRMHumanBoneName);
      slerpBoneEuler(
        thumbP,
        0,
        -this.orientation.frontDirZ * curlSign * 0.12 * relaxFactor,
        curlSign * 0.14 * relaxFactor,
        6.0,
        dt
      );
      slerpBoneEuler(thumbI, 0, 0, curlSign * 0.10 * relaxFactor, 6.0, dt);
    }
  }

  public update(
    dt: number,
    state: AssistantState,
    emotionHint: AssistantExpression,
    lipSync: LipSyncFrame,
    options: {
      animationIntensity: number;
      headMovementEnabled: boolean;
      gesturesEnabled: boolean;
      pointerX: number;
      pointerY: number;
      useProceduralWave?: boolean;
    }
  ): void {
    if (!this.vrm?.humanoid) return;

    this.elapsed += dt;
    const t = this.elapsed;
    const amp = clamp(options.animationIntensity, 0.2, 1.4);
    const speakVol = lipSync.isSpeaking ? lipSync.volume : 0;

    // Derived exact coordinate signs from the loaded VRM skeleton
    const front = this.orientation.frontDirZ; // -1 on aura.vrm (VRM 0.x), +1 on VRM 1.0
    const armDirL = this.orientation.armLeftDirX; // -1 on aura.vrm (VRM 0.x), +1 on VRM 1.0
    const downSignL = armDirL < 0 ? 1 : -1;
    const downSignR = -downSignL;

    // ------------------------------------------------------------------
    // 1. Subtle Human Breathing, Relaxed Shoulders & Natural Weight Shift
    // ------------------------------------------------------------------
    // Dual-frequency organic breathing (~13-14 breaths/min, slightly softer inhale/exhale)
    const breathRaw = Math.sin(t * 1.32) + 0.16 * Math.sin(t * 2.64 - 0.8);
    const breath = breathRaw * 0.86;
    const chestExpand = breath * 0.014 * amp;

    // Infrequent subtle weight shift between hips (never constant pendulum swinging)
    this.postureShiftTimer -= dt;
    if (this.postureShiftTimer <= 0) {
      this.postureShiftTimer = 5.8 + Math.random() * 6.5;
      this.postureShiftTarget = (Math.random() - 0.5) * 0.032 * amp;
    }
    this.postureShift = damp(this.postureShift, this.postureShiftTarget, 0.75, dt);
    const microSway = Math.sin(t * 0.27) * 0.009 * amp;
    this.swayOffset = damp(this.swayOffset, this.postureShift + microSway, 1.6, dt);

    // Subtle chest inclination when attentive/listening (positive for VRM 1.0 front +Z, negative for VRM 0.x front -Z)
    const attentiveLean = state === "listening" ? -front * 0.014 * amp : 0;

    slerpBoneEuler(
      this.getBone("hips"),
      0,
      Math.sin(t * 0.17) * 0.014 * amp,
      this.swayOffset * 0.55,
      3.0,
      dt
    );
    slerpBoneEuler(
      this.getBone("spine"),
      -front * chestExpand * 0.35 + attentiveLean,
      Math.sin(t * 0.21) * 0.010 * amp,
      -this.swayOffset * 0.38,
      3.2,
      dt
    );
    slerpBoneEuler(
      this.getBone("chest"),
      -front * chestExpand * 0.65,
      0,
      -this.swayOffset * 0.18,
      3.5,
      dt
    );
    slerpBoneEuler(
      this.getBone("upperChest"),
      -front * chestExpand * 0.45,
      Math.sin(t * 0.31) * 0.008 * amp,
      0,
      3.5,
      dt
    );

    // Relaxed lowered shoulders rising very subtly on inhale
    const shoulderLift = Math.max(0, breath) * 0.016 * amp;
    slerpBoneEuler(
      this.getBone("leftShoulder"),
      0,
      0,
      downSignL * (0.032 - shoulderLift),
      4.0,
      dt
    );
    slerpBoneEuler(
      this.getBone("rightShoulder"),
      0,
      0,
      downSignR * (0.032 - shoulderLift),
      4.0,
      dt
    );

    // ------------------------------------------------------------------
    // 2. Natural Eye Contact, Occasional Glance Away & Saccades
    // ------------------------------------------------------------------
    this.gazeTimer -= dt;
    if (this.gazeTimer <= 0) {
      const conversing = state === "listening" || state === "speaking";
      if (state === "thinking") {
        // Thoughtful slight side/up gaze, then back to camera
        this.gazeAwayActive = true;
        this.targetGazeX = (Math.random() > 0.5 ? 1 : -1) * (0.055 + Math.random() * 0.045);
        this.targetGazeY = 0.045 + Math.random() * 0.035;
        this.gazeTimer = 1.6 + Math.random() * 1.8;
      } else if (!this.gazeAwayActive && Math.random() < (conversing ? 0.28 : 0.38)) {
        // Brief natural look-away break (avoids eerie frozen staring)
        this.gazeAwayActive = true;
        this.targetGazeX = (Math.random() > 0.5 ? 1 : -1) * (0.045 + Math.random() * 0.04);
        this.targetGazeY = (Math.random() - 0.35) * 0.035;
        this.gazeTimer = 0.9 + Math.random() * 1.2;
      } else {
        // Return calmly to natural eye contact with camera / slight user pointer tracking
        this.gazeAwayActive = false;
        this.targetGazeX = clamp(options.pointerX, -1, 1) * 0.055 + (Math.random() - 0.5) * 0.015;
        this.targetGazeY = -clamp(options.pointerY, -1, 1) * 0.04 + (Math.random() - 0.5) * 0.012;
        this.gazeTimer = conversing ? 2.6 + Math.random() * 2.8 : 2.2 + Math.random() * 3.0;
      }
    }
    this.gazeX = damp(this.gazeX, this.targetGazeX, 6.2, dt);
    this.gazeY = damp(this.gazeY, this.targetGazeY, 6.2, dt);

    const leftEye = this.getBone("leftEye");
    const rightEye = this.getBone("rightEye");
    if (leftEye && rightEye) {
      // For VRM 0.x (front = -Z), +rotX looks UP (+Y), +rotY looks char's LEFT (+X world / viewer right).
      const eyePitchX = -front * this.gazeY;
      const eyeYawY = this.gazeX;
      slerpBoneEuler(leftEye, eyePitchX, eyeYawY, 0, 12.0, dt);
      slerpBoneEuler(rightEye, eyePitchX, eyeYawY, 0, 12.0, dt);
    } else if (this.vrm?.expressionManager) {
      if (this.lookLeftKey)
        this.vrm.expressionManager.setValue(this.lookLeftKey, clamp(this.gazeX * 3.5, 0, 1));
      if (this.lookRightKey)
        this.vrm.expressionManager.setValue(this.lookRightKey, clamp(-this.gazeX * 3.5, 0, 1));
      if (this.lookUpKey)
        this.vrm.expressionManager.setValue(this.lookUpKey, clamp(this.gazeY * 3.5, 0, 1));
      if (this.lookDownKey)
        this.vrm.expressionManager.setValue(this.lookDownKey, clamp(-this.gazeY * 3.5, 0, 1));
    }

    // ------------------------------------------------------------------
    // 3. Coordinated Head Movement, Gentle Tilt & Occasional Listening Nod
    // ------------------------------------------------------------------
    let tHeadPitch = 0; // positive = look UP
    let tHeadYaw = 0;   // positive = turn toward viewer's right
    let tHeadRoll = 0;  // subtle tilt

    if (options.headMovementEnabled) {
      // Infrequent natural idle head tilt
      this.idleTiltTimer -= dt;
      if (this.idleTiltTimer <= 0) {
        this.idleTiltTimer = 4.8 + Math.random() * 5.8;
        this.idleTiltTarget = (Math.random() - 0.5) * 0.055 * amp;
      }

      // Softly track pointer with slight lag, keeping calm composure
      tHeadPitch = -clamp(options.pointerY, -1, 1) * 0.052 + Math.sin(t * 0.42) * 0.011 * amp;
      tHeadYaw = clamp(options.pointerX, -1, 1) * 0.115 + Math.sin(t * 0.29) * 0.016 * amp;
      tHeadRoll = this.idleTiltTarget + this.swayOffset * 0.25;

      // Subtle follow with brief gaze-away shifts
      if (this.gazeAwayActive) {
        tHeadYaw += this.targetGazeX * 0.35;
        tHeadPitch += this.targetGazeY * 0.22;
      }

      if (state === "listening") {
        tHeadRoll += 0.036 * amp; // attentive slight head tilt
        tHeadPitch -= 0.012 * amp;
        this.nodTimer -= dt;
        if (this.nodTimer <= 0 && this.nodElapsed < 0) {
          this.nodElapsed = 0;
          this.nodTimer = 4.4 + Math.random() * 4.5;
        }
      } else if (state === "greeting") {
        tHeadRoll += 0.032 * amp;
        tHeadPitch += 0.014 * amp;
      } else if (state === "thinking") {
        tHeadPitch += 0.038 * amp;
        tHeadYaw += 0.05 * amp;
        tHeadRoll -= 0.034 * amp;
      } else if (state === "speaking" && lipSync.isSpeaking) {
        tHeadPitch += Math.sin(t * 3.1) * speakVol * 0.022 * amp;
        tHeadYaw += Math.sin(t * 1.45) * speakVol * 0.018 * amp;
        tHeadRoll += Math.sin(t * 1.8) * speakVol * 0.020 * amp;
      }

      if (emotionHint === "happy" || emotionHint === "goodbye") {
        tHeadRoll += (state === "emotional" ? 0.042 : 0.022) * amp;
        tHeadPitch += (state === "emotional" ? 0.024 : 0.012) * amp;
      } else if (emotionHint === "sad") {
        tHeadPitch -= (state === "emotional" ? 0.092 : 0.055) * amp;
        tHeadRoll -= (state === "emotional" ? 0.040 : 0.020) * amp;
      } else if (emotionHint === "surprised") {
        tHeadPitch += (state === "emotional" ? 0.062 : 0.032) * amp;
      } else if (emotionHint === "angry" && state === "emotional") {
        tHeadPitch -= 0.032 * amp;
        tHeadYaw += 0.015 * amp;
      } else if (emotionHint === "confused") {
        tHeadRoll += (state === "emotional" ? 0.095 : 0.050) * amp;
        tHeadYaw += (state === "emotional" ? 0.055 : 0.028) * amp;
        tHeadPitch += 0.015 * amp;
      } else if (emotionHint === "concerned") {
        tHeadPitch -= (state === "emotional" ? 0.052 : 0.028) * amp;
        tHeadRoll -= (state === "emotional" ? 0.038 : 0.020) * amp;
      }

      // Single natural downward nod impulse (never continuous bobbing)
      if (this.nodElapsed >= 0) {
        this.nodElapsed += dt;
        const p = this.nodElapsed / this.nodDuration;
        if (p >= 1) {
          this.nodElapsed = -1;
        } else {
          // Smooth down-and-back arc
          tHeadPitch -= Math.sin(p * Math.PI) * 0.068 * amp;
        }
      }
    }

    // Anatomical clamps for head/neck comfort
    const rotXTarget = clamp(-front * tHeadPitch, -0.22, 0.22);
    const rotYTarget = clamp(tHeadYaw, -0.32, 0.32);
    const rotZTarget = clamp(tHeadRoll, -0.14, 0.14);

    this.headX = damp(this.headX, rotXTarget, 3.6, dt);
    this.headY = damp(this.headY, rotYTarget, 3.6, dt);
    this.headZ = damp(this.headZ, rotZTarget, 3.4, dt);

    slerpBoneEuler(
      this.getBone("neck"),
      this.headX * 0.38,
      this.headY * 0.38,
      this.headZ * 0.36,
      5.2,
      dt
    );
    slerpBoneEuler(
      this.getBone("head"),
      this.headX * 0.62,
      this.headY * 0.62,
      this.headZ * 0.64,
      5.2,
      dt
    );

    // ------------------------------------------------------------------
    // 4. Arms & Hands — MOSTLY RELAXED & DOWN, Occasional Subtle Gestures
    // ------------------------------------------------------------------
    const speakingNow = options.gesturesEnabled && state === "speaking" && lipSync.isSpeaking;
    if (speakingNow && speakVol > 0.18) {
      if (this.gestureTimer > 0) {
        this.gestureTimer -= dt;
      } else {
        this.gestureCooldown -= dt;
        if (this.gestureCooldown <= 0) {
          // Trigger one gentle, short conversational emphasis (~1.4-2.4s), then return hands down
          this.gestureTimer = 1.3 + Math.random() * 1.1;
          this.gestureCooldown = 2.6 + Math.random() * 3.2;
          const r = Math.random();
          this.gestureActiveSide = r < 0.42 ? "right" : r < 0.78 ? "left" : "both";
        }
      }
    } else {
      this.gestureTimer = Math.max(0, this.gestureTimer - dt * 1.8);
      this.gestureCooldown = Math.max(0.6, this.gestureCooldown - dt * 0.4);
    }

    const rawGestureTarget =
      this.gestureTimer > 0 && speakingNow ? clamp(speakVol * 1.15, 0.25, 0.85) : 0;
    this.gestureStrength = damp(this.gestureStrength, rawGestureTarget, rawGestureTarget > this.gestureStrength ? 3.2 : 2.6, dt);

    const gLeft =
      this.gestureActiveSide === "left" || this.gestureActiveSide === "both"
        ? this.gestureStrength
        : 0;
    const gRight =
      this.gestureActiveSide === "right" || this.gestureActiveSide === "both"
        ? this.gestureStrength
        : 0;

    // Tiny breathing drift in arms so shoulders/elbows aren't frozen statues
    const armBreath = Math.max(0, breath) * 0.012 * amp;

    // Keep arms strictly DOWN beside hips/upper thighs during IDLE, LISTENING, THINKING & calm SPEAKING
    const forwardRestX = -front * 0.04;
    const isGreetingWave =
      options.gesturesEnabled &&
      options.useProceduralWave !== false &&
      state === "greeting";
    this.waveBlend = damp(this.waveBlend, isGreetingWave ? 1 : 0, isGreetingWave ? 4.2 : 3.2, dt);
    if (this.waveBlend > 0.02) {
      this.wavePhase += dt * 7.2;
    } else {
      this.wavePhase = 0;
    }
    const wb = this.waveBlend;

    // Subtle emotional posture modulation (stays relaxed and natural below waist)
    const emoLift =
      options.gesturesEnabled && state === "emotional" && (emotionHint === "happy" || emotionHint === "surprised")
        ? 0.065 * amp
        : 0;

    const lArmZ = downSignL * clamp(this.restArmAngle - armBreath - (gLeft * 0.075 + emoLift) * amp, 1.20, 1.46);
    const rArmZRest = downSignR * clamp(this.restArmAngle - armBreath - (gRight * 0.075 + emoLift) * amp, 1.20, 1.46);
    const rArmZWave = downSignR * 0.42;
    const rArmZ = rArmZRest + (rArmZWave - rArmZRest) * wb;

    // Subtle forward conversational swing (low, calm, near waist/hip level — NEVER chest height while idle)
    const lArmX = clamp(forwardRestX - front * (gLeft * (0.09 + 0.03 * Math.sin(t * 1.7)) + emoLift * 0.6) * amp, -0.24, 0.24);
    const rArmXRest = clamp(forwardRestX - front * (gRight * (0.10 + 0.03 * Math.sin(t * 1.5 + 0.9)) + emoLift * 0.6) * amp, -0.24, 0.24);
    const rArmXWave = -front * 0.26;
    const rArmX = rArmXRest + (rArmXWave - rArmXRest) * wb;

    // Natural slight elbow flexion forward toward viewer (+Z world) for BOTH VRM 0.x & 1.0
    const elbowSignL = -1;
    const elbowSignR = 1;
    const lElbowY = elbowSignL * clamp(0.18 + (gLeft * (0.20 + 0.05 * Math.sin(t * 2.1)) + emoLift * 0.8) * amp, 0.10, 0.48);
    const rElbowYRest = elbowSignR * clamp(0.18 + (gRight * (0.22 + 0.05 * Math.cos(t * 1.9)) + emoLift * 0.8) * amp, 0.10, 0.48);
    const rElbowY = rElbowYRest * (1 - wb) + (elbowSignR * 0.22) * wb;
    const rElbowZ = (-downSignR * (1.42 + 0.16 * Math.sin(this.wavePhase))) * wb;

    // Subtle wrist relaxation / gentle wave tilt
    const lHandZ = gLeft * Math.sin(t * 2.3) * 0.07 * amp;
    const rHandZ = (-gRight * Math.cos(t * 2.1) * 0.07 * amp) * (1 - wb) + (-downSignR * 0.16 * Math.sin(this.wavePhase - 0.4)) * wb;

    slerpBoneEuler(this.getBone("leftUpperArm"), lArmX, 0, lArmZ, 4.0, dt);
    slerpBoneEuler(this.getBone("rightUpperArm"), rArmX, 0, rArmZ, 4.5, dt);
    slerpBoneEuler(this.getBone("leftLowerArm"), 0, lElbowY, 0, 4.4, dt);
    slerpBoneEuler(this.getBone("rightLowerArm"), 0, rElbowY, rElbowZ, 5.0, dt);
    slerpBoneEuler(this.getBone("leftHand"), 0, 0, lHandZ, 4.8, dt);
    slerpBoneEuler(this.getBone("rightHand"), 0, 0, rHandZ, 5.4, dt);

    // Relax right fingers gracefully open during greeting wave
    this.updateFingers(dt, gLeft, Math.max(gRight, wb * 0.9));
  }
}
