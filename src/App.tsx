import { useCallback, useEffect, useRef, useState } from "react";
import {
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Settings,
  AlertCircle,
  X,
} from "lucide-react";
import {
  AURA_GREETING,
  AssistantExpression,
  AssistantState,
  AuraSettings,
  AvatarMode,
  ConversationMessage,
  DEFAULT_SETTINGS,
  LipSyncFrame,
  ModelOption,
  VoiceOption,
  VrmModelInfo,
} from "./types/aura";
import {
  fetchHealth,
  fetchModels,
  fetchVoices,
  sendChatMessage,
  synthesizeSpeech,
} from "./services/api";
import { VoiceSessionManager } from "./audio/voiceSession";
import { AuraSceneEngine } from "./hologram/AuraSceneEngine";
import { AuraViewport } from "./components/AuraViewport";
import { ConversationPanel } from "./components/ConversationPanel";
import { ControlBar } from "./components/ControlBar";
import { SettingsModal } from "./components/SettingsModal";

const SETTINGS_KEY = "aura_settings_v1";
const HISTORY_KEY = "aura_history_v1";

function createGreetingMessage(): ConversationMessage {
  return {
    id: `greeting-${Date.now()}`,
    role: "assistant",
    content: AURA_GREETING,
    timestamp: Date.now(),
    source: "greeting",
  };
}

function loadSavedSettings(): AuraSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function loadSavedMessages(): ConversationMessage[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [createGreetingMessage()];
    const parsed = JSON.parse(raw) as ConversationMessage[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return [createGreetingMessage()];
    }
    return parsed;
  } catch {
    return [createGreetingMessage()];
  }
}

const DEFAULT_LIP_SYNC: LipSyncFrame = {
  volume: 0,
  bass: 0,
  mid: 0,
  high: 0,
  isSpeaking: false,
  visemes: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
  spectrum: new Float32Array(32),
};

export default function App() {
  const [settings, setSettings] = useState<AuraSettings>(loadSavedSettings);
  const [messages, setMessages] = useState<ConversationMessage[]>(loadSavedMessages);
  const [assistantState, setAssistantState] = useState<AssistantState>("ready");
  const [expressionHint, setExpressionHint] = useState<AssistantExpression>("happy");
  const [isLiveConnected, setIsLiveConnected] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [isBusyText, setIsBusyText] = useState(false);

  const [liveInputDraft, setLiveInputDraft] = useState("");
  const [liveOutputDraft, setLiveOutputDraft] = useState("");
  const inputDraftRef = useRef("");
  const outputDraftRef = useRef("");

  const [models, setModels] = useState<ModelOption[]>([]);
  const [voices, setVoices] = useState<VoiceOption[]>([
    { id: "Zephyr", display_name: "Zephyr", gender: "female", language_code: "en-US", description: "Warm & clear" },
    { id: "Kore", display_name: "Kore", gender: "female", language_code: "en-US", description: "Confident & composed" },
    { id: "Aoede", display_name: "Aoede", gender: "female", language_code: "en-US", description: "Friendly & expressive" },
    { id: "Leda", display_name: "Leda", gender: "female", language_code: "en-US", description: "Soft & serene" },
  ]);
  const [geminiConfigured, setGeminiConfigured] = useState<boolean | null>(null);

  const [avatarMode, setAvatarMode] = useState<AvatarMode>("hologram-portrait");
  const [vrmInfo, setVrmInfo] = useState<VrmModelInfo | null>(null);
  const [vrmError, setVrmError] = useState<string | null>(null);

  const [panelOpen, setPanelOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const sceneEngineRef = useRef<AuraSceneEngine | null>(null);
  const voiceManagerRef = useRef<VoiceSessionManager | null>(null);
  const lipSyncRef = useRef<LipSyncFrame | null>(null);
  const micLevelRef = useRef(0);
  const chatAbortRef = useRef<AbortController | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // Persist settings & conversation history in localStorage (clearly labeled as local browser storage)
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Ignore quota errors
    }
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(
        HISTORY_KEY,
        JSON.stringify(messages.slice(-settings.historyLimit))
      );
    } catch {
      // Ignore quota errors
    }
  }, [messages, settings.historyLimit]);

  // Append finalized message respecting history limit
  const appendMessage = useCallback(
    (
      role: ConversationMessage["role"],
      content: string,
      source: ConversationMessage["source"]
    ) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      setMessages((prev) => {
        const next: ConversationMessage[] = [
          ...prev,
          {
            id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            role,
            content: trimmed,
            timestamp: Date.now(),
            source,
          },
        ];
        return next.slice(-Math.max(10, settingsRef.current.historyLimit));
      });
    },
    []
  );

  // Relax initial greeting smile smoothly back to neutral
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setExpressionHint((prev) => (prev === "happy" ? "neutral" : prev));
    }, 3600);
    return () => window.clearTimeout(timer);
  }, []);

  // Load backend health, supported models & voices
  useEffect(() => {
    fetchHealth()
      .then((h) => setGeminiConfigured(h.geminiConfigured))
      .catch(() => setGeminiConfigured(false));

    fetchModels()
      .then((list) => {
        if (list.length > 0) setModels(list);
      })
      .catch(() => {});

    fetchVoices()
      .then((list) => {
        if (list.length > 0) setVoices(list);
      })
      .catch(() => {});
  }, []);

  // Initialize VoiceSessionManager once
  useEffect(() => {
    const manager = new VoiceSessionManager({
      onStateChange: (nextState) => setAssistantState(nextState),
      onConnectionChange: (connected) => setIsLiveConnected(connected),
      onMicLevel: (lvl) => {
        micLevelRef.current = lvl;
      },
      onInputTranscript: (chunk) => {
        // Flush any prior output draft cleanly when user starts a new turn
        if (outputDraftRef.current.trim()) {
          appendMessage("assistant", outputDraftRef.current, "voice");
          outputDraftRef.current = "";
          setLiveOutputDraft("");
        }
        inputDraftRef.current += chunk;
        setLiveInputDraft(inputDraftRef.current);
      },
      onOutputTranscript: (chunk) => {
        // Flush user input draft as soon as AURA starts replying
        if (inputDraftRef.current.trim()) {
          appendMessage("user", inputDraftRef.current, "voice");
          inputDraftRef.current = "";
          setLiveInputDraft("");
        }
        outputDraftRef.current += chunk;
        setLiveOutputDraft(outputDraftRef.current);
      },
      onTurnComplete: () => {
        if (inputDraftRef.current.trim()) {
          appendMessage("user", inputDraftRef.current, "voice");
          inputDraftRef.current = "";
          setLiveInputDraft("");
        }
        if (outputDraftRef.current.trim()) {
          appendMessage("assistant", outputDraftRef.current, "voice");
          outputDraftRef.current = "";
          setLiveOutputDraft("");
        }
      },
      onInterrupted: () => {
        if (outputDraftRef.current.trim()) {
          appendMessage("assistant", `${outputDraftRef.current.trim()} (interrupted)`, "voice");
          outputDraftRef.current = "";
          setLiveOutputDraft("");
        }
      },
      onExpressionHint: (expr) => {
        setExpressionHint(expr);
      },
      onToolAction: (action, payload) => {
        if (action === "setting" && typeof payload.setting === "string") {
          const key = payload.setting as "glowIntensity" | "hologramOpacity" | "particleDensity";
          const val = Number(payload.value);
          if (Number.isFinite(val)) {
            setSettings((prev) => ({ ...prev, [key]: val }));
          }
        }
        if (action === "toolCall" && typeof payload.name === "string") {
          if (payload.name === "get_current_time") {
            const res = payload.result as { currentTime?: string };
            if (res?.currentTime) {
              appendMessage("system", `Time checked · ${res.currentTime}`, "tool");
            }
          }
        }
      },
      onError: (msg) => {
        setErrorBanner(msg);
      },
    });

    manager.setVolume(settingsRef.current.volume);
    manager.setMicSensitivity(settingsRef.current.micSensitivity);
    voiceManagerRef.current = manager;

    return () => {
      manager.dispose();
      voiceManagerRef.current = null;
    };
  }, [appendMessage]);

  // Sync audio preferences live
  useEffect(() => {
    voiceManagerRef.current?.setVolume(settings.volume);
  }, [settings.volume]);

  useEffect(() => {
    voiceManagerRef.current?.setMicSensitivity(settings.micSensitivity);
  }, [settings.micSensitivity]);

  useEffect(() => {
    voiceManagerRef.current?.setMicMuted(micMuted);
  }, [micMuted]);

  useEffect(() => {
    voiceManagerRef.current?.setSpeakerMuted(speakerMuted);
  }, [speakerMuted]);

  // Track fullscreen changes
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const updateSettings = useCallback((patch: Partial<AuraSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      if (
        voiceManagerRef.current?.getIsConnected() &&
        ("systemPrompt" in patch || "language" in patch || "responseStyle" in patch)
      ) {
        voiceManagerRef.current.sendContextUpdate(next);
      }
      if ("speakerDeviceId" in patch && patch.speakerDeviceId) {
        voiceManagerRef.current?.setSpeakerDevice(patch.speakerDeviceId);
      }
      return next;
    });
  }, []);

  const handleToggleConversation = useCallback(async () => {
    setErrorBanner(null);
    const manager = voiceManagerRef.current;
    if (!manager) return;

    if (manager.getIsConnected()) {
      manager.stop("ready");
      return;
    }

    await manager.start(settingsRef.current);
  }, []);

  const handleInterrupt = useCallback(() => {
    chatAbortRef.current?.abort();
    voiceManagerRef.current?.interrupt();
  }, []);

  const handleSendText = useCallback(
    async (text: string) => {
      setErrorBanner(null);
      const manager = voiceManagerRef.current;

      // If live Gemini voice session is active, inject text right into the real-time voice stream
      if (manager?.getIsConnected()) {
        appendMessage("user", text, "text");
        manager.sendLiveText(text);
        return;
      }

      // Otherwise call /api/chat via Gemini Interactions API (+ optional /api/tts for spoken output + lip sync)
      chatAbortRef.current?.abort();
      const abort = new AbortController();
      chatAbortRef.current = abort;

      const priorHistory = messagesRef.current.slice(-settingsRef.current.historyLimit);
      appendMessage("user", text, "text");
      setIsBusyText(true);
      setAssistantState("thinking");
      setExpressionHint("thinking");

      try {
        const res = await sendChatMessage(
          {
            message: text,
            history: priorHistory,
            model: settingsRef.current.textModel,
            language: settingsRef.current.language,
            responseStyle: settingsRef.current.responseStyle,
            systemPrompt: settingsRef.current.systemPrompt,
          },
          abort.signal
        );

        appendMessage("assistant", res.reply, "text");
        setExpressionHint("happy");

        if (settingsRef.current.autoSpeakTextReplies && !speakerMuted) {
          try {
            const tts = await synthesizeSpeech(
              res.reply,
              settingsRef.current.voiceName,
              settingsRef.current.language,
              abort.signal
            );
            await manager?.playWavBase64(
              tts.audio,
              settingsRef.current.speakerDeviceId
            );
          } catch (ttsErr) {
            if (!abort.signal.aborted) {
              setAssistantState("ready");
              setErrorBanner(
                ttsErr instanceof Error
                  ? `Voice playback unavailable: ${ttsErr.message}`
                  : "Voice playback unavailable."
              );
            }
          }
        } else {
          setAssistantState("ready");
        }
      } catch (err) {
        if (abort.signal.aborted) return;
        setAssistantState("error");
        setErrorBanner(
          err instanceof Error ? err.message : "Failed to reach Gemini AI service."
        );
      } finally {
        if (!abort.signal.aborted) {
          setIsBusyText(false);
        }
      }
    },
    [appendMessage, speakerMuted]
  );

  const handleVrmFileSelected = useCallback(async (file: File) => {
    setVrmError(null);
    setErrorBanner(null);
    if (!sceneEngineRef.current) return;
    try {
      await sceneEngineRef.current.loadVrmFromFile(file);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not load the selected VRM avatar.";
      setVrmError(message);
      setErrorBanner(message);
    }
  }, []);

  const handleClearVrm = useCallback(() => {
    setVrmError(null);
    sceneEngineRef.current?.clearVrm();
  }, []);

  const handleNewConversation = useCallback(() => {
    chatAbortRef.current?.abort();
    voiceManagerRef.current?.stopPlayback();
    inputDraftRef.current = "";
    outputDraftRef.current = "";
    setLiveInputDraft("");
    setLiveOutputDraft("");
    setMessages([createGreetingMessage()]);
    setErrorBanner(null);
    setExpressionHint("happy");
    if (!isLiveConnected) setAssistantState("ready");
  }, [isLiveConnected]);

  const handleClearHistory = useCallback(() => {
    chatAbortRef.current?.abort();
    voiceManagerRef.current?.stopPlayback();
    inputDraftRef.current = "";
    outputDraftRef.current = "";
    setLiveInputDraft("");
    setLiveOutputDraft("");
    setMessages([]);
    setErrorBanner(null);
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  const getLipSync = useCallback((dt: number): LipSyncFrame => {
    const manager = voiceManagerRef.current;
    if (!manager) return DEFAULT_LIP_SYNC;
    return manager.lipSync.update(dt, manager.getIsPlaybackActive());
  }, []);

  const activeModelLabel = isLiveConnected
    ? settings.liveModel
    : settings.textModel;

  return (
    <div className="flex flex-col w-screen h-screen bg-[#030712] text-slate-100 overflow-hidden">
      {/* Top Navigation Bar (clean 3-zone header) */}
      <header className="flex items-center justify-between gap-6 h-13 px-5 bg-[#050b18]/96 border-b border-cyan-400/14 shrink-0 z-20">
        {/* Zone 1: Brand Wordmark */}
        <div
          className="text-lg font-semibold tracking-[0.22em] text-cyan-100 whitespace-nowrap shrink-0"
          style={{ fontFamily: "var(--font-display)" }}
        >
          AURA
        </div>

        {/* Zone 2: Concise live metadata (unboxed text with typographic separators) */}
        <div className="hidden sm:flex items-center gap-2.5 text-xs text-slate-400 truncate">
          <span
            className={
              isLiveConnected
                ? "text-cyan-300 font-medium"
                : assistantState === "error" || geminiConfigured === false
                ? "text-amber-300 font-medium"
                : "text-slate-300"
            }
          >
            {isLiveConnected
              ? "Live Voice Active"
              : geminiConfigured === false
              ? "API Key Required"
              : "Connected"}
          </span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="font-mono text-[11px] text-slate-300">{activeModelLabel}</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span>
            {settings.language === "hi-IN"
              ? "Hindi"
              : settings.language === "bilingual"
              ? "English / Hindi"
              : "English"}
          </span>
        </div>

        {/* Zone 3: Workspace actions */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-300 hover:text-cyan-200 hover:bg-white/6 transition-colors cursor-pointer"
            title={panelOpen ? "Hide conversation panel" : "Show conversation panel"}
            aria-label={panelOpen ? "Hide conversation panel" : "Show conversation panel"}
          >
            {panelOpen ? (
              <PanelRightClose className="w-4 h-4" />
            ) : (
              <PanelRightOpen className="w-4 h-4" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-300 hover:text-cyan-200 hover:bg-white/6 transition-colors cursor-pointer"
            title="Settings"
            aria-label="Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleToggleFullscreen}
            className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-300 hover:text-cyan-200 hover:bg-white/6 transition-colors cursor-pointer"
            title={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          >
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
          </button>
        </div>
      </header>

      {/* Non-blocking contextual error banner */}
      {errorBanner && (
        <div className="flex items-center justify-between gap-3 px-5 py-2 bg-amber-950/65 border-b border-amber-400/25 text-xs text-amber-100 shrink-0 z-20">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span className="truncate">{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-amber-300 hover:text-amber-100 shrink-0 cursor-pointer"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Split Workspace: Left/Center 3D Hologram + Right Conversation Panel */}
      <main className="flex-1 flex min-h-0 overflow-hidden">
        <div className="relative flex-1 min-w-0 h-full">
          <AuraViewport
            settings={settings}
            assistantState={assistantState}
            expressionHint={expressionHint}
            avatarMode={avatarMode}
            vrmInfo={vrmInfo}
            getLipSync={getLipSync}
            micLevelRef={micLevelRef}
            lipSyncRef={lipSyncRef}
            onEngineReady={(eng) => {
              sceneEngineRef.current = eng;
            }}
            onAvatarModeChange={(mode, info) => {
              setAvatarMode(mode);
              setVrmInfo(info);
            }}
            onVrmFileSelected={handleVrmFileSelected}
          />
        </div>

        {panelOpen && (
          <div className="hidden lg:block w-[360px] xl:w-[400px] h-full shrink-0">
            <ConversationPanel
              messages={messages}
              liveInputDraft={liveInputDraft}
              liveOutputDraft={liveOutputDraft}
              state={assistantState}
              lipSyncRef={lipSyncRef}
              micLevelRef={micLevelRef}
              onQuickPrompt={handleSendText}
              onClearHistory={handleClearHistory}
              onNewConversation={handleNewConversation}
              isBusy={isBusyText && !isLiveConnected}
            />
          </div>
        )}
      </main>

      {/* Bottom Control Dock */}
      <ControlBar
        state={assistantState}
        isLiveConnected={isLiveConnected}
        micMuted={micMuted}
        speakerMuted={speakerMuted}
        volume={settings.volume}
        isBusyText={isBusyText}
        onToggleConversation={handleToggleConversation}
        onToggleMicMute={() => setMicMuted((m) => !m)}
        onToggleSpeakerMute={() => setSpeakerMuted((m) => !m)}
        onVolumeChange={(v) => {
          setSpeakerMuted(v === 0);
          updateSettings({ volume: v });
        }}
        onInterrupt={handleInterrupt}
        onSendText={handleSendText}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        settings={settings}
        models={models}
        voices={voices}
        avatarMode={avatarMode}
        vrmInfo={vrmInfo}
        vrmError={vrmError}
        onClose={() => setSettingsOpen(false)}
        onChange={updateSettings}
        onResetDefaults={() => setSettings(DEFAULT_SETTINGS)}
        onUploadVrm={handleVrmFileSelected}
        onClearVrm={handleClearVrm}
      />
    </div>
  );
}
