import { useEffect, useRef, useState } from "react";
import { RotateCcw, Upload, X } from "lucide-react";
import {
  AURA_VRM_PATH,
  AuraSettings,
  AvatarMode,
  DEFAULT_SETTINGS,
  ModelOption,
  VoiceOption,
  VrmModelInfo,
} from "../types/aura";
import { AudioDeviceList, listAudioDevices } from "../audio/audioUtils";

interface SettingsModalProps {
  open: boolean;
  settings: AuraSettings;
  models: ModelOption[];
  voices: VoiceOption[];
  avatarMode: AvatarMode;
  vrmInfo: VrmModelInfo | null;
  vrmError: string | null;
  onClose: () => void;
  onChange: (patch: Partial<AuraSettings>) => void;
  onResetDefaults: () => void;
  onUploadVrm: (file: File) => void;
  onReloadDefaultVrm: () => void;
}

type TabKey = "avatar" | "voice" | "ai" | "graphics";

export function SettingsModal({
  open,
  settings,
  models,
  voices,
  avatarMode,
  vrmInfo,
  vrmError,
  onClose,
  onChange,
  onResetDefaults,
  onUploadVrm,
  onReloadDefaultVrm,
}: SettingsModalProps) {
  const [tab, setTab] = useState<TabKey>("avatar");
  const [devices, setDevices] = useState<AudioDeviceList>({
    inputs: [],
    outputs: [],
    supportsSinkSelection: false,
  });
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    listAudioDevices().then(setDevices);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const textModels = models.filter((m) => m.mode === "text");
  const liveModels = models.filter((m) => m.mode === "voice");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#02050e]/78"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="AURA AI Settings"
        className="w-full max-w-2xl max-h-[86vh] flex flex-col bg-[#070f22] border border-cyan-400/25 rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-cyan-400/14 shrink-0">
          <h2
            className="text-base font-semibold text-slate-100 tracking-wide"
            style={{ fontFamily: "var(--font-display)" }}
          >
            AURA AI Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/8 transition-colors cursor-pointer"
            aria-label="Close settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1 px-6 pt-3 pb-2 border-b border-cyan-400/10 shrink-0">
          {(["avatar", "voice", "ai", "graphics"] as TabKey[]).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-lg capitalize transition-colors whitespace-nowrap cursor-pointer ${
                tab === key
                  ? "bg-cyan-500/18 text-cyan-200 border border-cyan-400/35"
                  : "text-slate-400 hover:text-slate-200 border border-transparent"
              }`}
            >
              {key === "ai" ? "Intelligence" : key}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto aura-scroll px-6 py-5 space-y-5">
          {tab === "avatar" && (
            <>
              <div className="p-4 rounded-xl bg-[#0b1630] border border-cyan-400/14 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-medium text-slate-100">
                      {avatarMode === "vrm" && vrmInfo
                        ? vrmInfo.name
                        : avatarMode === "loading"
                        ? "Loading avatar..."
                        : "Avatar model unavailable"}
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {avatarMode === "vrm" && vrmInfo
                        ? `VRM ${vrmInfo.version} · ${vrmInfo.boneCount} bones · ${vrmInfo.expressions.length} expressions detected`
                        : `Default path: public${AURA_VRM_PATH}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      ref={fileRef}
                      type="file"
                      accept=".vrm"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) onUploadVrm(file);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-cyan-100 bg-cyan-500/18 hover:bg-cyan-500/28 border border-cyan-400/35 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Replace VRM</span>
                    </button>
                    <button
                      type="button"
                      onClick={onReloadDefaultVrm}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-cyan-100 bg-white/5 hover:bg-white/10 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                      title={`Reload public${AURA_VRM_PATH}`}
                    >
                      Use Default
                    </button>
                  </div>
                </div>

                {avatarMode === "vrm" && vrmInfo && (
                  <div className="space-y-1.5 pt-2 border-t border-white/8 text-[11px] text-slate-300">
                    <div>
                      Mouth visemes:{" "}
                      <span className="text-cyan-200 font-mono">
                        {vrmInfo.supportedMouthShapes.length > 0
                          ? vrmInfo.supportedMouthShapes.join(", ")
                          : "None detected"}
                      </span>
                    </div>
                    <div>
                      Emotions:{" "}
                      <span className="text-cyan-200">
                        {vrmInfo.supportedEmotions.length > 0
                          ? vrmInfo.supportedEmotions.join(", ")
                          : "Neutral only"}
                      </span>
                    </div>
                    <div>
                      Eye blink: {vrmInfo.hasBlink ? "Blink" : "Missing"}
                      {vrmInfo.hasBlinkLR ? " + Left/Right" : ""}
                      <span aria-hidden="true" className="mx-2 text-slate-600">
                        ·
                      </span>
                      Eye rig: {vrmInfo.hasEyeBones ? "Active" : "Expression fallback"}
                      <span aria-hidden="true" className="mx-2 text-slate-600">
                        ·
                      </span>
                      Fingers: {vrmInfo.hasFingerBones ? "Articulated" : "Standard"}
                    </div>
                  </div>
                )}

                {vrmError && (
                  <p className="text-xs text-rose-300 pt-1">{vrmError}</p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <ToggleRow
                  label="Avatar animation"
                  checked={settings.animationEnabled}
                  onChange={(v) => onChange({ animationEnabled: v })}
                />
                <ToggleRow
                  label="Hologram shader effects"
                  checked={settings.hologramEnabled}
                  onChange={(v) => onChange({ hologramEnabled: v })}
                />
                <ToggleRow
                  label="Automatic blinking"
                  checked={settings.autoBlinkEnabled}
                  onChange={(v) => onChange({ autoBlinkEnabled: v })}
                />
                <ToggleRow
                  label="Head movement"
                  checked={settings.headMovementEnabled}
                  onChange={(v) => onChange({ headMovementEnabled: v })}
                />
                <ToggleRow
                  label="Hand & arm gestures"
                  checked={settings.gesturesEnabled}
                  onChange={(v) => onChange({ gesturesEnabled: v })}
                />
              </div>

              <SliderRow
                label="Avatar scale"
                value={settings.avatarScale}
                min={0.7}
                max={1.35}
                step={0.02}
                display={`${Math.round(settings.avatarScale * 100)}%`}
                onChange={(v) => onChange({ avatarScale: v })}
              />
              <SliderRow
                label="Animation intensity"
                value={settings.animationIntensity}
                min={0.2}
                max={1.5}
                step={0.05}
                display={`${Math.round(settings.animationIntensity * 100)}%`}
                onChange={(v) => onChange({ animationIntensity: v })}
              />
              <SliderRow
                label="Hologram opacity"
                value={settings.hologramOpacity}
                min={0.55}
                max={1.0}
                step={0.02}
                display={`${Math.round(settings.hologramOpacity * 100)}%`}
                onChange={(v) => onChange({ hologramOpacity: v })}
              />
              <SliderRow
                label="Edge glow intensity"
                value={settings.glowIntensity}
                min={0.1}
                max={1.5}
                step={0.05}
                display={`${Math.round(settings.glowIntensity * 100)}%`}
                onChange={(v) => onChange({ glowIntensity: v })}
              />

              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-300">
                  Hologram color tone
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(["cyan", "sapphire", "ice"] as const).map((tint) => (
                    <button
                      key={tint}
                      type="button"
                      onClick={() => onChange({ hologramTint: tint })}
                      className={`px-3 py-2 text-xs font-medium rounded-lg border capitalize transition-colors cursor-pointer ${
                        settings.hologramTint === tint
                          ? "bg-cyan-500/18 border-cyan-400/45 text-cyan-100"
                          : "bg-[#0a1428] border-slate-700/50 text-slate-300 hover:border-slate-500"
                      }`}
                    >
                      {tint}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === "voice" && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <SelectRow
                  label="Voice preset"
                  value={settings.voiceName}
                  onChange={(v) => onChange({ voiceName: v })}
                  options={voices.map((voice) => ({
                    value: voice.id,
                    label: `${voice.display_name} (${voice.gender})`,
                  }))}
                />
                <SelectRow
                  label="Language preference"
                  value={settings.language}
                  onChange={(v) =>
                    onChange({ language: v as AuraSettings["language"] })
                  }
                  options={[
                    { value: "en-US", label: "English (US)" },
                    { value: "hi-IN", label: "Hindi (हिंदी)" },
                    { value: "bilingual", label: "Bilingual (English + Hindi)" },
                  ]}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <SelectRow
                  label="Microphone"
                  value={settings.micDeviceId}
                  onChange={(v) => onChange({ micDeviceId: v })}
                  options={[
                    { value: "default", label: "System default microphone" },
                    ...devices.inputs
                      .filter((d) => d.deviceId && d.deviceId !== "default")
                      .map((d, i) => ({
                        value: d.deviceId,
                        label: d.label || `Microphone ${i + 1}`,
                      })),
                  ]}
                />
                <SelectRow
                  label="Speaker output"
                  value={settings.speakerDeviceId}
                  onChange={(v) => onChange({ speakerDeviceId: v })}
                  options={[
                    { value: "default", label: "System default speaker" },
                    ...(devices.supportsSinkSelection
                      ? devices.outputs
                          .filter((d) => d.deviceId && d.deviceId !== "default")
                          .map((d, i) => ({
                            value: d.deviceId,
                            label: d.label || `Speaker ${i + 1}`,
                          }))
                      : []),
                  ]}
                />
              </div>

              <SliderRow
                label="Output volume"
                value={settings.volume}
                min={0}
                max={1}
                step={0.02}
                display={`${Math.round(settings.volume * 100)}%`}
                onChange={(v) => onChange({ volume: v })}
              />
              <SliderRow
                label="Microphone sensitivity"
                value={settings.micSensitivity}
                min={0.2}
                max={1.5}
                step={0.05}
                display={`${Math.round(settings.micSensitivity * 100)}%`}
                onChange={(v) => onChange({ micSensitivity: v })}
              />

              <label className="flex items-center justify-between p-3.5 rounded-xl bg-[#0a1428] border border-cyan-400/14 cursor-pointer">
                <div>
                  <span className="block text-xs font-medium text-slate-200">
                    Speak typed chat replies aloud
                  </span>
                  <span className="block text-[11px] text-slate-400 mt-0.5">
                    Synthesizes spoken audio with real-time synchronized lip movement
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autoSpeakTextReplies}
                  onChange={(e) => onChange({ autoSpeakTextReplies: e.target.checked })}
                  className="w-4 h-4 accent-cyan-400"
                />
              </label>
            </>
          )}

          {tab === "ai" && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <SelectRow
                  label="Voice intelligence profile"
                  value={settings.liveModel}
                  onChange={(v) => onChange({ liveModel: v })}
                  options={
                    liveModels.length > 0
                      ? liveModels.map((m) => ({ value: m.id, label: m.label }))
                      : [{ value: "gemini-4-live", label: "AURA Voice Realtime" }]
                  }
                />
                <SelectRow
                  label="Conversation profile"
                  value={settings.textModel}
                  onChange={(v) => onChange({ textModel: v })}
                  options={
                    textModels.length > 0
                      ? textModels.map((m) => ({ value: m.id, label: m.label }))
                      : [
                          { value: "gemini-helium", label: "AURA Core" },
                          { value: "gemini-3.5-flash-lite", label: "AURA Core Lite" },
                        ]
                  }
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <SelectRow
                  label="Response style"
                  value={settings.responseStyle}
                  onChange={(v) =>
                    onChange({ responseStyle: v as AuraSettings["responseStyle"] })
                  }
                  options={[
                    { value: "concise", label: "Concise & crisp" },
                    { value: "balanced", label: "Balanced conversational" },
                    { value: "detailed", label: "Detailed explanations" },
                  ]}
                />
                <SelectRow
                  label="Reasoning depth"
                  value={settings.thinkingLevel}
                  onChange={(v) =>
                    onChange({ thinkingLevel: v as AuraSettings["thinkingLevel"] })
                  }
                  options={[
                    { value: "minimal", label: "Minimal (Fastest dialogue)" },
                    { value: "low", label: "Low" },
                    { value: "medium", label: "Medium" },
                    { value: "high", label: "High (Deep reasoning)" },
                  ]}
                />
              </div>

              <SliderRow
                label="Conversation history limit"
                value={settings.historyLimit}
                min={10}
                max={100}
                step={5}
                display={`${settings.historyLimit} messages`}
                onChange={(v) => onChange({ historyLimit: v })}
              />

              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-300">
                  System instructions (AURA AI personality)
                </label>
                <textarea
                  value={settings.systemPrompt}
                  onChange={(e) => onChange({ systemPrompt: e.target.value })}
                  rows={6}
                  className="w-full p-3 text-xs leading-relaxed text-slate-100 bg-[#0a1428] border border-cyan-400/18 focus:border-cyan-400/55 rounded-xl outline-none resize-y aura-scroll"
                />
              </div>
            </>
          )}

          {tab === "graphics" && (
            <>
              <SliderRow
                label="Particle density"
                value={settings.particleDensity}
                min={0.1}
                max={1.0}
                step={0.05}
                display={`${Math.round(settings.particleDensity * 100)}%`}
                onChange={(v) => onChange({ particleDensity: v })}
              />
              <SliderRow
                label="Bloom intensity"
                value={settings.bloomIntensity}
                min={0}
                max={1.5}
                step={0.05}
                display={`${Math.round(settings.bloomIntensity * 100)}%`}
                onChange={(v) => onChange({ bloomIntensity: v })}
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <SelectRow
                  label="Rendering quality"
                  value={settings.renderQuality}
                  onChange={(v) =>
                    onChange({ renderQuality: v as AuraSettings["renderQuality"] })
                  }
                  options={[
                    { value: "performance", label: "Performance" },
                    { value: "balanced", label: "Balanced" },
                    { value: "high", label: "High" },
                  ]}
                />
                <SelectRow
                  label="Target frame rate"
                  value={String(settings.targetFps)}
                  onChange={(v) => onChange({ targetFps: v === "30" ? 30 : 60 })}
                  options={[
                    { value: "60", label: "60 FPS (Smooth desktop)" },
                    { value: "30", label: "30 FPS (Battery saver)" },
                  ]}
                />
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-between px-6 py-3.5 border-t border-cyan-400/12 bg-[#040916]/80 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (tab === "ai") onChange({ systemPrompt: DEFAULT_SETTINGS.systemPrompt });
              else onResetDefaults();
            }}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{tab === "ai" ? "Reset prompt" : "Reset defaults"}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-[#031018] bg-cyan-500 hover:bg-cyan-400 rounded-lg transition-colors cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (val: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between px-3.5 py-2.5 rounded-lg bg-[#0a1428] border border-cyan-400/12 cursor-pointer">
      <span className="text-xs text-slate-200">{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="w-4 h-4 accent-cyan-400"
      />
    </label>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (val: number) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-300 font-medium">{label}</span>
        <span className="font-mono text-[11px] tabular-nums text-cyan-200">
          {display}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="aura-slider w-full"
      />
    </div>
  );
}

function SelectRow({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (val: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-medium text-slate-300">{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full h-9 px-3 text-xs text-slate-100 bg-[#0a1428] border border-cyan-400/18 focus:border-cyan-400/55 rounded-lg outline-none transition-colors cursor-pointer"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value} className="bg-[#070f22] text-slate-100">
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}
