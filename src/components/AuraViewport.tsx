import { useEffect, useRef, useState } from "react";
import { RotateCcw, Upload, AlertTriangle } from "lucide-react";
import chamberBackdrop from "../assets/images/aura_chamber_backdrop_1797869570084.jpg";
import {
  AssistantExpression,
  AssistantState,
  AuraSettings,
  AvatarMode,
  LipSyncFrame,
  VrmModelInfo,
} from "../types/aura";
import { AuraSceneEngine } from "../hologram/AuraSceneEngine";

interface AuraViewportProps {
  settings: AuraSettings;
  assistantState: AssistantState;
  expressionHint: AssistantExpression;
  avatarMode: AvatarMode;
  vrmInfo: VrmModelInfo | null;
  getLipSync: (dt: number) => LipSyncFrame;
  micLevelRef: React.MutableRefObject<number>;
  lipSyncRef: React.MutableRefObject<LipSyncFrame | null>;
  onEngineReady: (engine: AuraSceneEngine) => void;
  onAvatarModeChange: (mode: AvatarMode, info: VrmModelInfo | null) => void;
  onVrmFileSelected: (file: File) => void;
}

const STATE_LABELS: Record<AssistantState, string> = {
  offline: "Standby",
  connecting: "Connecting",
  ready: "Ready",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
  error: "Attention Needed",
};

export function AuraViewport({
  settings,
  assistantState,
  expressionHint,
  avatarMode,
  vrmInfo,
  getLipSync,
  micLevelRef,
  lipSyncRef,
  onEngineReady,
  onAvatarModeChange,
  onVrmFileSelected,
}: AuraViewportProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<AuraSceneEngine | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const getLipSyncRef = useRef(getLipSync);
  getLipSyncRef.current = getLipSync;

  const [isDragging, setIsDragging] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const engine = new AuraSceneEngine(
      container,
      settings,
      (dt) => getLipSyncRef.current(dt),
      {
        onAvatarModeChange,
        onWebGLFailure: (msg) => setWebglError(msg),
        onLipSyncFrame: (frame) => {
          lipSyncRef.current = frame;
        },
      }
    );

    engineRef.current = engine;
    onEngineReady(engine);

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
    // Intentionally initialize WebGL engine strictly once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push settings & state updates into the living scene without rebuilding WebGL
  useEffect(() => {
    engineRef.current?.applySettings(settings);
  }, [settings]);

  useEffect(() => {
    engineRef.current?.setAssistantState(assistantState);
  }, [assistantState]);

  useEffect(() => {
    engineRef.current?.setExpressionHint(expressionHint);
  }, [expressionHint]);

  // Poll micLevelRef gently into engine on frames where listening
  useEffect(() => {
    let raf = 0;
    const sync = () => {
      engineRef.current?.setMicLevel(micLevelRef.current);
      raf = requestAnimationFrame(sync);
    };
    raf = requestAnimationFrame(sync);
    return () => cancelAnimationFrame(raf);
  }, [micLevelRef]);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onVrmFileSelected(file);
    }
  };

  return (
    <div
      className="relative w-full h-full overflow-hidden bg-[#030712] select-none"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Atmospheric architectural observatory chamber backdrop */}
      <img
        src={chamberBackdrop}
        alt=""
        aria-hidden="true"
        referrerPolicy="no-referrer"
        className="absolute inset-0 w-full h-full object-cover opacity-55 pointer-events-none"
      />
      {/* Radial depth vignette focusing eye cleanly on the hologram dais */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(circle at 50% 48%, rgba(6, 182, 212, 0.08) 0%, rgba(3, 7, 18, 0.35) 45%, rgba(3, 7, 18, 0.88) 100%)",
        }}
      />

      {/* Isolated WebGL canvas mount container */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Graceful WebGL failure fallback */}
      {webglError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center p-8 text-center bg-[#030712]/90">
          <AlertTriangle className="w-8 h-8 text-amber-400 mb-3" />
          <h2
            className="text-lg font-semibold text-slate-100 mb-2"
            style={{ fontFamily: "var(--font-display)" }}
          >
            3D Rendering Unavailable
          </h2>
          <p className="text-sm text-slate-300 max-w-md">{webglError}</p>
        </div>
      )}

      {/* Subtle top-left status & avatar mode caption (zero pill clutter) */}
      <div className="absolute top-4 left-5 z-10 pointer-events-none flex flex-col gap-1">
        <div className="flex items-center gap-2 text-xs text-cyan-200/90 tracking-wide">
          <span className="font-medium">{STATE_LABELS[assistantState]}</span>
          <span aria-hidden="true" className="text-slate-500">
            ·
          </span>
          <span className="text-slate-300/85">
            {avatarMode === "vrm" && vrmInfo
              ? `${vrmInfo.name} (VRM ${vrmInfo.version})`
              : "Hologram Projection"}
          </span>
        </div>
        {avatarMode !== "vrm" && (
          <p className="text-[11px] text-slate-400/85">
            Drop a .vrm 1.0 avatar file here to switch to 3D humanoid rig
          </p>
        )}
      </div>

      {/* Subtle bottom-right camera & VRM quick controls */}
      <div className="absolute bottom-4 right-4 z-10 flex items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept=".vrm"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onVrmFileSelected(file);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#071024]/88 hover:bg-[#0d1c3c] border border-cyan-400/20 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Load a VRM 1.0 or 0.x avatar file"
        >
          <Upload className="w-3.5 h-3.5 text-cyan-300" />
          <span>Load VRM</span>
        </button>
        <button
          type="button"
          onClick={() => engineRef.current?.resetCamera()}
          className="inline-flex items-center justify-center w-8 h-8 text-slate-200 bg-[#071024]/88 hover:bg-[#0d1c3c] border border-cyan-400/20 rounded-lg transition-colors cursor-pointer"
          title="Reset camera angle"
          aria-label="Reset camera angle"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Drag-and-drop overlay */}
      {isDragging && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#030712]/80 border-2 border-dashed border-cyan-400/60 pointer-events-none">
          <Upload className="w-10 h-10 text-cyan-300 mb-3" />
          <p
            className="text-base font-medium text-cyan-100"
            style={{ fontFamily: "var(--font-display)" }}
          >
            Drop your VRM 1.0 avatar to load
          </p>
          <p className="text-xs text-slate-400 mt-1">
            Supports humanoid bones, A/I/U/E/O visemes, blink, and expressions
          </p>
        </div>
      )}
    </div>
  );
}
