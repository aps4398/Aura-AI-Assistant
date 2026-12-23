import { useEffect, useState } from "react";
import { Activity, X } from "lucide-react";
import { AssistantExpression, AssistantState } from "../types/aura";
import { ManualAnimationPreset } from "../avatar/auraAnimationConfig";
import { AvatarDebugSnapshot } from "../avatar/AvatarController";
import { AuraSceneEngine } from "../hologram/AuraSceneEngine";

interface AnimationDebugPanelProps {
  engineRef: React.MutableRefObject<AuraSceneEngine | null>;
  assistantState: AssistantState;
  expressionHint: AssistantExpression;
  onTriggerTest: (preset: ManualAnimationPreset) => void;
  onClose: () => void;
}

const TEST_BUTTONS: Array<{
  preset: ManualAnimationPreset;
  label: string;
  clip: string;
}> = [
  { preset: "wave", label: "Wave", clip: "Wave.vrma" },
  { preset: "happy", label: "Happy", clip: "Peace.vrma" },
  { preset: "sad", label: "Sad", clip: "Sad.vrma" },
  { preset: "angry", label: "Angry", clip: "Angry.vrma" },
  { preset: "surprised", label: "Surprised", clip: "Surprised.vrma" },
  { preset: "thinking", label: "Thinking", clip: "Thinking.vrma" },
  { preset: "confused", label: "Confused", clip: "LookAround.vrma" },
  { preset: "goodbye", label: "Goodbye", clip: "Goodbye.vrma" },
  { preset: "idle", label: "Idle", clip: "Procedural" },
];

export function AnimationDebugPanel({
  engineRef,
  assistantState,
  expressionHint,
  onTriggerTest,
  onClose,
}: AnimationDebugPanelProps) {
  const [snapshot, setSnapshot] = useState<AvatarDebugSnapshot | null>(null);

  useEffect(() => {
    const read = () => {
      const eng = engineRef.current;
      if (eng) {
        setSnapshot(eng.getAnimationDebugSnapshot());
      }
    };
    read();
    const id = window.setInterval(read, 160);
    return () => window.clearInterval(id);
  }, [engineRef]);

  const anim = snapshot?.animation;
  const expr = snapshot?.expression;

  const currentAnimName =
    anim?.activeClip ?? (anim?.playbackStatus === "idle" ? "Idle (procedural)" : "—");
  const activeActionLabel = anim?.activeAction
    ? `${anim.activeAction} · ${anim.activeActionTime.toFixed(1)}/${anim.activeActionDuration.toFixed(1)}s · w=${anim.blendWeight.toFixed(2)}`
    : "None";

  return (
    <div
      className="absolute top-14 left-3 z-20 w-[300px] max-w-[calc(100%-24px)] rounded-xl bg-[#050d1d]/92 border border-cyan-400/25 backdrop-blur-md text-slate-200 shadow-2xl pointer-events-auto"
      role="region"
      aria-label="Animation Debug Panel"
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-cyan-400/15">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-cyan-200">
          <Activity className="w-3.5 h-3.5 text-cyan-400" />
          <span>Animation Debugger</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-slate-100 p-0.5 rounded cursor-pointer"
          aria-label="Close animation debug panel"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="px-3 py-2.5 space-y-1.5 text-[11px]">
        <Row label="Current Animation" value={currentAnimName} accent />
        <Row label="Current Emotion" value={`${expressionHint} (${assistantState})`} />
        <Row
          label="Loading Status"
          value={
            anim
              ? `${anim.loadingStatus} · ${anim.loadedClipCount}/${anim.totalCatalogClips} clips${
                  anim.failedClipCount > 0 ? ` (${anim.failedClipCount} failed)` : ""
                }`
              : "initializing"
          }
          warn={Boolean(anim && anim.failedClipCount > 0)}
        />
        <Row label="Playback Status" value={anim?.playbackStatus ?? "idle"} />
        <Row
          label="VRM Expression"
          value={
            expr
              ? `${expr.activeExpression} (${expr.activeWeight.toFixed(2)})`
              : "—"
          }
        />
        <Row label="Active Action" value={activeActionLabel} />
        <Row
          label="Last Error"
          value={anim?.lastError ?? "None"}
          warn={Boolean(anim?.lastError)}
        />
      </div>

      <div className="px-3 pb-3 pt-2 border-t border-cyan-400/15">
        <div className="text-[10px] uppercase tracking-wider text-slate-400 mb-2">
          Manual Animation Tests
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {TEST_BUTTONS.map((btn) => {
            const isActive =
              (btn.preset === "idle" && assistantState === "ready" && expressionHint === "neutral") ||
              (btn.preset === "wave" && assistantState === "greeting") ||
              (btn.preset === "thinking" && assistantState === "thinking") ||
              (btn.preset !== "idle" &&
                btn.preset !== "wave" &&
                btn.preset !== "thinking" &&
                assistantState === "emotional" &&
                expressionHint === btn.preset);
            return (
              <button
                key={btn.preset}
                type="button"
                onClick={() => onTriggerTest(btn.preset)}
                title={`Play ${btn.clip}`}
                data-anim-test={btn.preset}
                className={`h-7 px-2 text-[11px] font-medium rounded-md border transition-colors cursor-pointer ${
                  isActive
                    ? "bg-cyan-500/25 border-cyan-400/70 text-cyan-100"
                    : "bg-[#09162e] border-slate-700/70 text-slate-200 hover:bg-[#10254a] hover:border-cyan-400/40"
                }`}
              >
                {btn.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Row({
  label,
  value,
  accent = false,
  warn = false,
}: {
  label: string;
  value: string;
  accent?: boolean;
  warn?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-2">
      <span className="text-slate-400 shrink-0">{label}</span>
      <span
        className={`text-right font-mono text-[10px] leading-tight whitespace-nowrap ${
          warn
            ? "text-amber-300 whitespace-normal break-words"
            : accent
            ? "text-cyan-200"
            : "text-slate-200"
        }`}
      >
        {value}
      </span>
    </div>
  );
}
