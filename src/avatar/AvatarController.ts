import { VRM } from "@pixiv/three-vrm";
import {
  AssistantExpression,
  AssistantState,
  LipSyncFrame,
} from "../types/aura";
import { VrmOrientationInfo } from "./vrmLoader";
import { ExpressionController, ExpressionDebugInfo } from "./ExpressionController";
import { MovementController } from "./MovementController";
import { LipSyncController } from "./LipSyncController";
import {
  AuraAnimationManager,
  AuraAnimationStatusSnapshot,
  PlayAnimationOptions,
} from "./AuraAnimationManager";

export type { AnimationBehaviorState, ManualAnimationPreset } from "./auraAnimationConfig";
export type { AuraAnimationStatusSnapshot as AnimationStatusSnapshot } from "./AuraAnimationManager";

export interface AvatarDebugSnapshot {
  animation: AuraAnimationStatusSnapshot;
  expression: ExpressionDebugInfo;
}

export interface AvatarUpdateOptions {
  state: AssistantState;
  emotionHint: AssistantExpression;
  lipSync: LipSyncFrame;
  animationEnabled: boolean;
  animationIntensity: number;
  autoBlinkEnabled: boolean;
  headMovementEnabled: boolean;
  gesturesEnabled: boolean;
  pointerX: number;
  pointerY: number;
}

/**
 * Centralized VRM avatar animation controller orchestrating:
 * - MovementController (relaxed hands-down base pose, breathing, eye gaze, head, subtle gestures)
 * - AuraAnimationManager (primary `aps4398/Aura-Animation` VRMA clips blended smoothly via slerp)
 * - ExpressionController (VRM presets + ARKit facial expressions + natural blinking)
 * - LipSyncController (real-time audio-driven A/I/U/E/O mouth sync)
 * under one single delta-time `vrm.update(dt)` cycle with zero animation conflicts.
 */
export class AvatarController {
  public readonly auraAnim = new AuraAnimationManager();
  public readonly expressions = new ExpressionController();
  public readonly movement = new MovementController();
  public readonly lipSync = new LipSyncController();

  private vrm: VRM | null = null;
  private wasPaused = false;

  public getAnimationStatus(): AuraAnimationStatusSnapshot {
    return this.auraAnim.getStatus();
  }

  public getDebugSnapshot(): AvatarDebugSnapshot {
    return {
      animation: this.auraAnim.getStatus(),
      expression: this.expressions.getDebugInfo(),
    };
  }

  public playAnimation(
    nameOrPath: string,
    options?: PlayAnimationOptions
  ): Promise<boolean> {
    return this.auraAnim.triggerManualClip(nameOrPath, options);
  }

  public returnToIdle(): void {
    this.auraAnim.returnToIdle();
  }

  public attach(vrm: VRM | null, orientation?: VrmOrientationInfo): void {
    this.vrm = vrm;
    this.wasPaused = false;
    this.movement.attach(vrm, orientation);
    this.expressions.attach(vrm);
    this.lipSync.attach(vrm);
    void this.auraAnim.attach(vrm);
    if (vrm) {
      vrm.update(0.016);
      this.expressions.applyMicroMorphs();
    }
  }

  public reset(): void {
    this.auraAnim.reset();
    this.expressions.resetWeights();
    this.movement.resetPose();
    this.lipSync.reset();
    if (this.vrm) {
      this.vrm.update(0.016);
      this.expressions.applyMicroMorphs();
    }
  }

  public update(dt: number, options: AvatarUpdateOptions): void {
    if (!this.vrm) return;

    if (!options.animationEnabled) {
      if (!this.wasPaused) {
        this.wasPaused = true;
        this.lipSync.reset();
        this.vrm.update(dt);
        this.expressions.applyMicroMorphs();
      }
      return;
    }
    this.wasPaused = false;

    const waveManagedByVrma = this.auraAnim.isClipReadyOrPending("animations/Wave.vrma");

    this.movement.update(dt, options.state, options.emotionHint, options.lipSync, {
      animationIntensity: options.animationIntensity,
      headMovementEnabled: options.headMovementEnabled,
      gesturesEnabled: options.gesturesEnabled,
      pointerX: options.pointerX,
      pointerY: options.pointerY,
      useProceduralWave: !waveManagedByVrma,
    });

    this.auraAnim.applyBlendedUpdate(dt, options.state, options.emotionHint, {
      animationEnabled: options.animationEnabled,
      gesturesEnabled: options.gesturesEnabled,
      animationIntensity: options.animationIntensity,
    });

    this.expressions.update(
      dt,
      options.state,
      options.emotionHint,
      options.lipSync,
      options.autoBlinkEnabled
    );

    this.lipSync.update(dt, options.lipSync);

    // Propagate normalized bones + VRM expressions once per frame AFTER all animation updates
    this.vrm.update(dt);

    // Layer ARKit facial expressions (brows, eye squint/wide, surprise jaw, asymmetric confused) cleanly after VRM update
    this.expressions.applyMicroMorphs();
  }

  public dispose(): void {
    this.auraAnim.dispose();
    this.vrm = null;
  }
}
