import { VRM } from "@pixiv/three-vrm";
import { LipSyncFrame, VisemeWeights } from "../types/aura";
import { resolveExpressionKey } from "./vrmLoader";

export interface VisemeCue {
  weights: Partial<VisemeWeights>;
  durationMs: number;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * Math.min(dt, 0.1)));
}

/**
 * Modular VRM lip synchronization controller.
 * - Maps A, I, U, E, O mouth weights dynamically to whichever expression keys
 *   the loaded VRM provides (supports both VRM 1.0 `aa/ih/ou/ee/oh` and VRM 0.x `a/i/u/e/o`).
 * - Supports future external phoneme/viseme cue injection via `pushVisemeCue()`.
 * - Strictly keeps mouth closed (0.0) when silent or when only the user is speaking.
 */
export class LipSyncController {
  private vrm: VRM | null = null;
  private keys: Record<keyof VisemeWeights, string | null> = {
    aa: null,
    ih: null,
    ou: null,
    ee: null,
    oh: null,
  };
  private current: VisemeWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  private cueQueue: Array<{ weights: VisemeWeights; remainingMs: number }> = [];

  public attach(vrm: VRM | null): void {
    this.vrm = vrm;
    const avail = new Set<string>();
    if (vrm?.expressionManager?.expressionMap) {
      for (const k of Object.keys(vrm.expressionManager.expressionMap)) {
        avail.add(k);
      }
    }
    this.keys = {
      aa: resolveExpressionKey(avail, ["aa", "a"]),
      ih: resolveExpressionKey(avail, ["ih", "i"]),
      ou: resolveExpressionKey(avail, ["ou", "u"]),
      ee: resolveExpressionKey(avail, ["ee", "e"]),
      oh: resolveExpressionKey(avail, ["oh", "o"]),
    };
    this.reset();
  }

  public getHasMouthSupport(): boolean {
    return Object.values(this.keys).some((k) => k !== null);
  }

  /**
   * Optional integration hook for phoneme/viseme timing streams from external TTS engines.
   */
  public pushVisemeCue(cue: VisemeCue): void {
    this.cueQueue.push({
      weights: {
        aa: cue.weights.aa ?? 0,
        ih: cue.weights.ih ?? 0,
        ou: cue.weights.ou ?? 0,
        ee: cue.weights.ee ?? 0,
        oh: cue.weights.oh ?? 0,
      },
      remainingMs: Math.max(20, cue.durationMs),
    });
  }

  public clearCues(): void {
    this.cueQueue = [];
  }

  public reset(): void {
    this.cueQueue = [];
    this.current = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    this.apply();
  }

  private apply(): void {
    if (!this.vrm?.expressionManager) return;
    (Object.keys(this.keys) as Array<keyof VisemeWeights>).forEach((shape) => {
      const key = this.keys[shape];
      if (key) {
        this.vrm!.expressionManager!.setValue(
          key,
          Math.max(0, Math.min(1, this.current[shape]))
        );
      }
    });
  }

  public update(dt: number, lipSync: LipSyncFrame): void {
    if (!this.vrm?.expressionManager) return;

    let target: VisemeWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

    // Prefer queued explicit phoneme/viseme cues if provided
    if (this.cueQueue.length > 0) {
      const active = this.cueQueue[0];
      target = active.weights;
      active.remainingMs -= dt * 1000;
      if (active.remainingMs <= 0) {
        this.cueQueue.shift();
      }
    } else if (lipSync.isSpeaking) {
      // Real-time audio-driven formant visemes strictly tied to output speech
      target = lipSync.visemes;
    }

    const attack = 22;
    const release = 14;
    const scale = 0.88;

    (Object.keys(this.current) as Array<keyof VisemeWeights>).forEach((shape) => {
      const t = target[shape] * scale;
      const rate = t > this.current[shape] ? attack : release;
      const next = damp(this.current[shape], t, rate, dt);
      this.current[shape] = next < 0.004 ? 0 : next;
    });

    this.apply();
  }
}
