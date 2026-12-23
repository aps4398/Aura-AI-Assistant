import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bug,
  Eye,
  Hand,
  Loader2,
  Move3d,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Upload,
} from "lucide-react";
import chamberBackdrop from "../assets/images/aura_chamber_backdrop_1797869570084.jpg";
import {
  AssistantExpression,
  AssistantState,
  AuraSettings,
  AvatarMode,
  LipSyncFrame,
  VrmModelInfo,
  mapAssistantStateToDisplay,
} from "../types/aura";
import { ManualAnimationPreset } from "../avatar/auraAnimationConfig";
import { AuraSceneEngine } from "../hologram/AuraSceneEngine";
import { AnimationDebugPanel } from "./AnimationDebugPanel";

interface AuraViewportProps {
  settings: AuraSettings;
  assistantState: AssistantState;
  expressionHint: AssistantExpression;
  avatarMode: AvatarMode;
  vrmInfo: VrmModelInfo | null;
  vrmLoadError: string | null;
  getLipSync: (dt: number) => LipSyncFrame;
  micLevelRef: React.MutableRefObject<number>;
  lipSyncRef: React.MutableRefObject<LipSyncFrame | null>;
  onEngineReady: (engine: AuraSceneEngine) => void;
  onAvatarModeChange: (mode: AvatarMode, info: VrmModelInfo | null) => void;
  onAvatarLoadError: (msg: string) => void;
  onVrmFileSelected: (file: File) => void;
  onPatchSettings: (patch: Partial<AuraSettings>) => void;
  onTriggerAnimationTest: (preset: ManualAnimationPreset) => void;
}

export function AuraViewport({
  settings,
  assistantState,
  expressionHint,
  avatarMode,
  vrmInfo,
  vrmLoadError,
  getLipSync,
  micLevelRef,
  lipSyncRef,
  onEngineReady,
  onAvatarModeChange,
  onAvatarLoadError,
  onVrmFileSelected,
  onPatchSettings,
  onTriggerAnimationTest,
}: AuraViewportProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<AuraSceneEngine | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [debugOpen, setDebugOpen] = useState(false);
  const getLipSyncRef = useRef(getLipSync);
  getLipSyncRef.current = getLipSync;
  const initialSettingsRef = useRef(settings);
  const onEngineReadyRef = useRef(onEngineReady);
  onEngineReadyRef.current = onEngineReady;
  const onAvatarModeChangeRef = useRef(onAvatarModeChange);
  onAvatarModeChangeRef.current = onAvatarModeChange;
  const onAvatarLoadErrorRef = useRef(onAvatarLoadError);
  onAvatarLoadErrorRef.current = onAvatarLoadError;

  const [isDragging, setIsDragging] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const engine = new AuraSceneEngine(
      container,
      initialSettingsRef.current,
      (dt) => getLipSyncRef.current(dt),
      {
        onAvatarModeChange: (mode, info) => onAvatarModeChangeRef.current(mode, info),
        onAvatarLoadError: (msg) => onAvatarLoadErrorRef.current(msg),
        onWebGLFailure: (msg) => setWebglError(msg),
        onLipSyncFrame: (frame) => {
          lipSyncRef.current = frame;
        },
      },
      () => micLevelRef.current
    );

    engineRef.current = engine;
    onEngineReadyRef.current(engine);

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [lipSyncRef, micLevelRef]);

  useEffect(() => {
    engineRef.current?.applySettings(settings);
  }, [settings]);

  useEffect(() => {
    engineRef.current?.setAssistantState(assistantState);
  }, [assistantState]);

  useEffect(() => {
    engineRef.current?.setExpressionHint(expressionHint);
  }, [expressionHint]);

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
    if (file) onVrmFileSelected(file);
  };

  const handleRetryLoad = () => {
    onAvatarLoadError("");
    engineRef.current?.loadDefaultAuraVrm();
  };

  const displayStatus = mapAssistantStateToDisplay(assistantState);

  return (
    <div
      className="relative w-full h-full overflow-hidden bg-[#030712] select-none"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Atmospheric architectural chamber backdrop */}
      <img
        src={chamberBackdrop}
        alt=""
        aria-hidden="true"
        referrerPolicy="no-referrer"
        className="absolute inset-0 w-full h-full object-cover opacity-55 pointer-events-none"
      />
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(circle at 50% 48%, rgba(6, 182, 212, 0.08) 0%, rgba(3, 7, 18, 0.32) 48%, rgba(3, 7, 18, 0.88) 100%)",
        }}
      />

      {/* Isolated WebGL canvas mount */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Loading overlay while fetching /models/aura.vrm */}
      {avatarMode === "loading" && !webglError && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center pointer-events-none">
          <div className="flex flex-col items-center gap-3 px-6 py-4 rounded-xl bg-[#050b18]/80 border border-cyan-400/20">
            <Loader2 className="w-6 h-6 text-cyan-300 animate-spin" />
            <p
              className="text-xs font-medium tracking-wider text-cyan-100"
              style={{ fontFamily: "var(--font-display)" }}
            >
              Loading AURA AI Avatar
            </p>
          </div>
        </div>
      )}

      {/* Clear UI error if primary VRM fails to load */}
      {avatarMode === "error" && !webglError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center p-6 text-center bg-[#030712]/82">
          <AlertTriangle className="w-8 h-8 text-amber-400 mb-3" />
          <h2
            className="text-base font-semibold text-slate-100 mb-1.5"
            style={{ fontFamily: "var(--font-display)" }}
          >
            Avatar Model Could Not Be Loaded
          </h2>
          <p className="text-xs text-slate-300 max-w-md mb-4">
            {vrmLoadError ||
              "Verify that public/models/aura.vrm exists and is a valid VRM file."}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRetryLoad}
              className="px-3.5 py-2 text-xs font-semibold text-[#031018] bg-cyan-500 hover:bg-cyan-400 rounded-lg transition-colors cursor-pointer"
            >
              Retry Loading
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0b152a] hover:bg-[#132447] border border-cyan-400/25 rounded-lg transition-colors cursor-pointer"
            >
              Choose VRM File
            </button>
          </div>
        </div>
      )}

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

      {/* Top-left live state caption */}
      <div className="absolute top-4 left-4 sm:left-5 z-10 pointer-events-none flex flex-col gap-0.5">
        <div className="flex items-center gap-2 text-xs tracking-wider">
          <span
            className={`font-semibold ${
              displayStatus === "SPEAKING"
                ? "text-cyan-300"
                : displayStatus === "GREETING"
                ? "text-teal-300"
                : displayStatus === "LISTENING"
                ? "text-sky-300"
                : displayStatus === "THINKING"
                ? "text-indigo-300"
                : displayStatus === "EMOTIONAL"
                ? "text-violet-300"
                : displayStatus === "ERROR"
                ? "text-amber-300"
                : "text-cyan-100"
            }`}
            style={{ fontFamily: "var(--font-display)" }}
          >
            {displayStatus}
          </span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="text-slate-300/90 text-[11px]">
            {vrmInfo ? `${vrmInfo.name}` : avatarMode === "loading" ? "Initializing" : "Unavailable"}
          </span>
        </div>
        <div className="text-[11px] text-slate-400/85">
          {assistantState === "speaking"
            ? "Lip sync active"
            : "Lip sync ready · awaiting audio input"}
        </div>
      </div>

      {/* Animation Debug Panel (toggleable via Debug button in bottom dock) */}
      {debugOpen && (
        <AnimationDebugPanel
          engineRef={engineRef}
          assistantState={assistantState}
          expressionHint={expressionHint}
          onTriggerTest={onTriggerAnimationTest}
          onClose={() => setDebugOpen(false)}
        />
      )}

      {/* Bottom avatar behavior controls dock (compact, mobile-scrollable, single-line) */}
      <div className="absolute bottom-3 left-3 right-3 z-10 flex items-center justify-between gap-2 pointer-events-none">
        <div className="flex items-center gap-1.5 overflow-x-auto max-w-full pb-0.5 pointer-events-auto">
          <ToggleControlButton
            active={settings.animationEnabled}
            onClick={() =>
              onPatchSettings({ animationEnabled: !settings.animationEnabled })
            }
            icon={
              settings.animationEnabled ? (
                <Pause className="w-3.5 h-3.5" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )
            }
            label={settings.animationEnabled ? "Pause" : "Animate"}
            title={
              settings.animationEnabled
                ? "Pause avatar animation"
                : "Start avatar animation"
            }
          />
          <ToggleControlButton
            active={settings.hologramEnabled}
            onClick={() =>
              onPatchSettings({ hologramEnabled: !settings.hologramEnabled })
            }
            icon={<Sparkles className="w-3.5 h-3.5" />}
            label="Hologram"
            title="Toggle holographic shader effects"
          />
          <ToggleControlButton
            active={settings.autoBlinkEnabled}
            onClick={() =>
              onPatchSettings({ autoBlinkEnabled: !settings.autoBlinkEnabled })
            }
            icon={<Eye className="w-3.5 h-3.5" />}
            label="Blink"
            title="Toggle automatic eye blinking"
          />
          <ToggleControlButton
            active={settings.headMovementEnabled}
            onClick={() =>
              onPatchSettings({
                headMovementEnabled: !settings.headMovementEnabled,
              })
            }
            icon={<Move3d className="w-3.5 h-3.5" />}
            label="Head"
            title="Toggle natural head movement"
          />
          <ToggleControlButton
            active={settings.gesturesEnabled}
            onClick={() =>
              onPatchSettings({ gesturesEnabled: !settings.gesturesEnabled })
            }
            icon={<Hand className="w-3.5 h-3.5" />}
            label="Gestures"
            title="Toggle hand and arm gestures"
          />
          <ToggleControlButton
            active={debugOpen}
            onClick={() => setDebugOpen((v) => !v)}
            icon={<Bug className="w-3.5 h-3.5" />}
            label="Debug"
            title="Toggle animation debugging panel"
          />
        </div>

        <div className="flex items-center gap-1.5 shrink-0 pointer-events-auto">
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
            className="hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 text-[11px] font-medium text-slate-200 bg-[#071024]/90 hover:bg-[#0e1f42] border border-cyan-400/20 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            title="Replace with another VRM avatar file"
          >
            <Upload className="w-3.5 h-3.5 text-cyan-300" />
            <span>Replace VRM</span>
          </button>
          <button
            type="button"
            onClick={() => engineRef.current?.resetAvatarPosition()}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 text-[11px] font-medium text-slate-200 bg-[#071024]/90 hover:bg-[#0e1f42] border border-cyan-400/20 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            title="Reset avatar position and camera"
            aria-label="Reset avatar position"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Reset Position</span>
          </button>
        </div>
      </div>

      {/* Drag-and-drop replacement overlay */}
      {isDragging && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#030712]/80 border-2 border-dashed border-cyan-400/60 pointer-events-none">
          <Upload className="w-10 h-10 text-cyan-300 mb-3" />
          <p
            className="text-base font-medium text-cyan-100"
            style={{ fontFamily: "var(--font-display)" }}
          >
            Drop a VRM avatar to load
          </p>
          <p className="text-xs text-slate-400 mt-1">
            Supports humanoid bones, A/I/U/E/O mouth shapes, blinking, and expressions
          </p>
        </div>
      )}
    </div>
  );
}

function ToggleControlButton({
  active,
  icon,
  label,
  title,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  title: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={`inline-flex items-center gap-1.5 h-8 px-2.5 text-[11px] font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
        active
          ? "bg-[#06182c]/92 border-cyan-400/55 text-cyan-100 hover:bg-[#0b2540]"
          : "bg-[#060f20]/90 border-slate-700/70 text-slate-300 hover:text-slate-100 hover:border-slate-500"
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
