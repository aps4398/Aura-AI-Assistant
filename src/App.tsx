import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Settings,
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
  classifyUserPromptIntent,
  inferEmotionFromText,
  isEmotionalExpression,
  mapAssistantStateToDisplay,
} from "./types/aura";
import { ManualAnimationPreset } from "./avatar/auraAnimationConfig";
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

const SETTINGS_KEY = "aura_settings_v2";
const HISTORY_KEY = "aura_history_v2";

function createGreetingMessage(): ConversationMessage {
  return {
    id: `greeting-${Date.now()}`,
    role: "assistant",
    content: AURA_GREETING,
    timestamp: Date.now(),
    source: "greeting",
    emotion: "relaxed",
  };
}

function loadSavedSettings(): AuraSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch (err) {
    console.warn("[AURA] Could not read saved settings from browser storage:", err);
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
  } catch (err) {
    console.warn("[AURA] Could not read saved conversation history:", err);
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
  const [expressionHint, setExpressionHint] = useState<AssistantExpression>("relaxed");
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
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);

  const [avatarMode, setAvatarMode] = useState<AvatarMode>("loading");
  const [vrmInfo, setVrmInfo] = useState<VrmModelInfo | null>(null);
  const [vrmError, setVrmError] = useState<string | null>(null);

  const [panelOpen, setPanelOpen] = useState(true);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const sceneEngineRef = useRef<AuraSceneEngine | null>(null);
  const voiceManagerRef = useRef<VoiceSessionManager | null>(null);
  const lipSyncRef = useRef<LipSyncFrame | null>(null);
  const micLevelRef = useRef(0);
  const chatAbortRef = useRef<AbortController | null>(null);
  const stateResetTimerRef = useRef<number | null>(null);
  const initialGreetingPlayedRef = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const clearStateTimer = useCallback(() => {
    if (stateResetTimerRef.current !== null) {
      window.clearTimeout(stateResetTimerRef.current);
      stateResetTimerRef.current = null;
    }
  }, []);

  const triggerTransientState = useCallback(
    (
      nextState: "greeting" | "emotional",
      emotion: AssistantExpression,
      durationMs: number
    ) => {
      clearStateTimer();
      setExpressionHint(emotion);
      setAssistantState(nextState);
      stateResetTimerRef.current = window.setTimeout(() => {
        stateResetTimerRef.current = null;
        setAssistantState((prev) => (prev === nextState ? "ready" : prev));
        setExpressionHint((prev) =>
          nextState === "greeting" && prev === "happy"
            ? "neutral"
            : nextState === "emotional" && prev === emotion
            ? "neutral"
            : prev
        );
      }, durationMs);
    },
    [clearStateTimer]
  );

  useEffect(() => {
    return () => clearStateTimer();
  }, [clearStateTimer]);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (err) {
      console.warn("[AURA] Could not save settings to browser storage:", err);
    }
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(
        HISTORY_KEY,
        JSON.stringify(messages.slice(-settings.historyLimit))
      );
    } catch (err) {
      console.warn("[AURA] Could not save conversation history:", err);
    }
  }, [messages, settings.historyLimit]);

  const appendMessage = useCallback(
    (
      role: ConversationMessage["role"],
      content: string,
      source: ConversationMessage["source"],
      emotion?: AssistantExpression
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
            emotion,
          },
        ];
        return next.slice(-Math.max(10, settingsRef.current.historyLimit));
      });
    },
    []
  );

  // Play initial greeting wave when avatar finishes loading (once per session)
  useEffect(() => {
    if (avatarMode === "vrm" && !initialGreetingPlayedRef.current && !isLiveConnected) {
      initialGreetingPlayedRef.current = true;
      triggerTransientState("greeting", "happy", 3000);
    }
  }, [avatarMode, isLiveConnected, triggerTransientState]);

  useEffect(() => {
    fetchHealth()
      .then((h) => setAiConfigured(h.aiConfigured))
      .catch((err) => {
        console.warn("[AURA] Health check unavailable:", err);
        setAiConfigured(false);
      });

    fetchModels()
      .then((list) => {
        if (list.length > 0) setModels(list);
      })
      .catch((err) => {
        console.warn("[AURA] Failed to load model catalog:", err);
      });

    fetchVoices()
      .then((list) => {
        if (list.length > 0) setVoices(list);
      })
      .catch((err) => {
        console.warn("[AURA] Failed to load voice catalog:", err);
      });
  }, []);

  useEffect(() => {
    const manager = new VoiceSessionManager({
      onStateChange: (nextState) => setAssistantState(nextState),
      onConnectionChange: (connected) => setIsLiveConnected(connected),
      onMicLevel: (lvl) => {
        micLevelRef.current = lvl;
      },
      onInputTranscript: (chunk) => {
        if (outputDraftRef.current.trim()) {
          const text = outputDraftRef.current;
          appendMessage("assistant", text, "voice", inferEmotionFromText(text));
          outputDraftRef.current = "";
          setLiveOutputDraft("");
        }
        inputDraftRef.current += chunk;
        setLiveInputDraft(inputDraftRef.current);
      },
      onOutputTranscript: (chunk) => {
        if (inputDraftRef.current.trim()) {
          appendMessage("user", inputDraftRef.current, "voice");
          inputDraftRef.current = "";
          setLiveInputDraft("");
        }
        outputDraftRef.current += chunk;
        setLiveOutputDraft(outputDraftRef.current);
        setExpressionHint(inferEmotionFromText(outputDraftRef.current));
      },
      onTurnComplete: () => {
        if (inputDraftRef.current.trim()) {
          appendMessage("user", inputDraftRef.current, "voice");
          inputDraftRef.current = "";
          setLiveInputDraft("");
        }
        if (outputDraftRef.current.trim()) {
          const text = outputDraftRef.current;
          const emo = inferEmotionFromText(text);
          appendMessage("assistant", text, "voice", emo);
          if (isEmotionalExpression(emo)) {
            triggerTransientState("emotional", emo, 4200);
          } else {
            setExpressionHint(emo);
          }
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
      onExpressionHint: (expr) => setExpressionHint(expr),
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
      onError: (msg) => setErrorBanner(msg),
    });

    manager.setVolume(settingsRef.current.volume);
    manager.setMicSensitivity(settingsRef.current.micSensitivity);
    voiceManagerRef.current = manager;

    return () => {
      manager.dispose();
      voiceManagerRef.current = null;
    };
  }, [appendMessage, triggerTransientState]);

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

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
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
    clearStateTimer();
    chatAbortRef.current?.abort();
    voiceManagerRef.current?.interrupt();
  }, [clearStateTimer]);

  const handleSendText = useCallback(
    async (text: string) => {
      setErrorBanner(null);
      clearStateTimer();
      const manager = voiceManagerRef.current;

      if (manager?.getIsConnected()) {
        appendMessage("user", text, "text");
        manager.sendLiveText(text);
        return;
      }

      chatAbortRef.current?.abort();
      const abort = new AbortController();
      chatAbortRef.current = abort;

      const userIntent = classifyUserPromptIntent(text);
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

        const replyEmotion = inferEmotionFromText(res.reply);
        // Prefer strong explicit user intent (e.g. "Hello AURA", "I feel sad", "Goodbye")
        // when the AI reply itself is neutral; otherwise use the reply's detected emotion.
        const finalEmotion: AssistantExpression =
          userIntent.state === "greeting"
            ? "happy"
            : isEmotionalExpression(replyEmotion)
            ? replyEmotion
            : isEmotionalExpression(userIntent.emotion)
            ? userIntent.emotion
            : "neutral";
        const triggerState: "greeting" | "emotional" | "ready" =
          userIntent.state === "greeting"
            ? "greeting"
            : isEmotionalExpression(finalEmotion)
            ? "emotional"
            : "ready";

        appendMessage("assistant", res.reply, "text", finalEmotion);
        setExpressionHint(finalEmotion);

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
            if (!abort.signal.aborted && triggerState !== "ready") {
              triggerTransientState(
                triggerState,
                finalEmotion,
                finalEmotion === "happy" && triggerState === "emotional" ? 5000 : 4200
              );
            }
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
        } else if (triggerState !== "ready") {
          triggerTransientState(
            triggerState,
            finalEmotion,
            finalEmotion === "happy" && triggerState === "emotional" ? 5200 : 4400
          );
        } else {
          setAssistantState("ready");
        }
      } catch (err) {
        if (abort.signal.aborted) return;
        setAssistantState("error");
        setErrorBanner(
          err instanceof Error ? err.message : "Failed to reach AURA AI service."
        );
      } finally {
        if (!abort.signal.aborted) {
          setIsBusyText(false);
        }
      }
    },
    [appendMessage, clearStateTimer, speakerMuted, triggerTransientState]
  );

  const handleTriggerAnimationTest = useCallback(
    (preset: ManualAnimationPreset) => {
      clearStateTimer();
      const eng = sceneEngineRef.current;

      if (preset === "idle") {
        setAssistantState("ready");
        setExpressionHint("neutral");
        eng?.returnAvatarToIdle();
        return;
      }
      if (preset === "wave") {
        setExpressionHint("happy");
        setAssistantState("greeting");
        void eng?.playAnimationClip("Wave.vrma", false);
        stateResetTimerRef.current = window.setTimeout(() => {
          stateResetTimerRef.current = null;
          setAssistantState("ready");
          setExpressionHint("neutral");
        }, 3200);
        return;
      }
      if (preset === "thinking") {
        setExpressionHint("thinking");
        setAssistantState("thinking");
        void eng?.playAnimationClip("Thinking.vrma", true);
        return;
      }

      const map: Record<
        Exclude<ManualAnimationPreset, "idle" | "wave" | "thinking">,
        { emotion: AssistantExpression; clip: string; durationMs: number }
      > = {
        happy: { emotion: "happy", clip: "Peace.vrma", durationMs: 6200 },
        sad: { emotion: "sad", clip: "Sad.vrma", durationMs: 4500 },
        angry: { emotion: "angry", clip: "Angry.vrma", durationMs: 4500 },
        surprised: { emotion: "surprised", clip: "Surprised.vrma", durationMs: 4500 },
        confused: { emotion: "confused", clip: "LookAround.vrma", durationMs: 4500 },
        goodbye: { emotion: "goodbye", clip: "Goodbye.vrma", durationMs: 4500 },
      };
      const cfg = map[preset];
      setExpressionHint(cfg.emotion);
      setAssistantState("emotional");
      void eng?.playAnimationClip(cfg.clip, false);
      stateResetTimerRef.current = window.setTimeout(() => {
        stateResetTimerRef.current = null;
        setAssistantState("ready");
        setExpressionHint("neutral");
      }, cfg.durationMs);
    },
    [clearStateTimer]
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

  const handleReloadDefaultVrm = useCallback(async () => {
    setVrmError(null);
    setErrorBanner(null);
    await sceneEngineRef.current?.loadDefaultAuraVrm();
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
    if (!isLiveConnected) {
      triggerTransientState("greeting", "happy", 2400);
    } else {
      setExpressionHint("happy");
    }
  }, [isLiveConnected, triggerTransientState]);

  const handleClearHistory = useCallback(() => {
    chatAbortRef.current?.abort();
    voiceManagerRef.current?.stopPlayback();
    inputDraftRef.current = "";
    outputDraftRef.current = "";
    setLiveInputDraft("");
    setLiveOutputDraft("");
    setMessages([]);
    setErrorBanner(null);
    setExpressionHint("neutral");
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch((err) => {
        console.warn("[AURA] Fullscreen request declined:", err);
      });
    } else {
      document.exitFullscreen?.().catch((err) => {
        console.warn("[AURA] Exit fullscreen failed:", err);
      });
    }
  }, []);

  const getLipSync = useCallback((dt: number): LipSyncFrame => {
    const manager = voiceManagerRef.current;
    if (!manager) return DEFAULT_LIP_SYNC;
    return manager.lipSync.update(dt, manager.getIsPlaybackActive());
  }, []);

  const displayStatus = mapAssistantStateToDisplay(assistantState);

  return (
    <div className="flex flex-col w-screen h-screen bg-[#030712] text-slate-100 overflow-hidden">
      {/* Top Bar — AURA AI branding only, zero third-party provider text */}
      <header className="flex items-center justify-between gap-4 sm:gap-6 h-13 px-4 sm:px-5 bg-[#050b18]/96 border-b border-cyan-400/14 shrink-0 z-20">
        <div
          className="text-base sm:text-lg font-semibold tracking-[0.2em] text-cyan-100 whitespace-nowrap shrink-0"
          style={{ fontFamily: "var(--font-display)" }}
        >
          AURA AI
        </div>

        <div className="hidden sm:flex items-center gap-2.5 text-xs tracking-wider truncate">
          <span
            className={
              aiConfigured === false
                ? "text-amber-300 font-medium"
                : "text-cyan-300 font-medium"
            }
            style={{ fontFamily: "var(--font-display)" }}
          >
            {aiConfigured === false ? "SERVICE OFFLINE" : "SYSTEM ONLINE"}
          </span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="font-mono text-[11px] text-slate-200">
            {displayStatus}
          </span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="text-slate-400">
            {settings.language === "hi-IN"
              ? "Hindi"
              : settings.language === "bilingual"
              ? "English / Hindi"
              : "English"}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (window.innerWidth < 1024) setMobilePanelOpen((v) => !v);
              else setPanelOpen((v) => !v);
            }}
            className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-300 hover:text-cyan-200 hover:bg-white/6 transition-colors cursor-pointer"
            title="Toggle conversation panel"
            aria-label="Toggle conversation panel"
          >
            {panelOpen || mobilePanelOpen ? (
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

      {/* Non-blocking error banner */}
      {errorBanner && (
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-2 bg-amber-950/65 border-b border-amber-400/25 text-xs text-amber-100 shrink-0 z-20">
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

      {/* Main Split Workspace */}
      <main className="relative flex-1 flex min-h-0 overflow-hidden">
        <div className="relative flex-1 min-w-0 h-full">
          <AuraViewport
            settings={settings}
            assistantState={assistantState}
            expressionHint={expressionHint}
            avatarMode={avatarMode}
            vrmInfo={vrmInfo}
            vrmLoadError={vrmError}
            getLipSync={getLipSync}
            micLevelRef={micLevelRef}
            lipSyncRef={lipSyncRef}
            onEngineReady={(eng) => {
              sceneEngineRef.current = eng;
            }}
            onAvatarModeChange={(mode, info) => {
              setAvatarMode(mode);
              setVrmInfo(info);
              if (mode === "vrm") setVrmError(null);
            }}
            onAvatarLoadError={(msg) => {
              setVrmError(msg || null);
              setErrorBanner(msg || null);
            }}
            onVrmFileSelected={handleVrmFileSelected}
            onPatchSettings={updateSettings}
            onTriggerAnimationTest={handleTriggerAnimationTest}
          />
        </div>

        {/* Desktop conversation panel */}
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

        {/* Mobile slide-over conversation drawer */}
        {mobilePanelOpen && (
          <div className="lg:hidden absolute inset-0 z-30 flex justify-end bg-[#02050e]/65">
            <div className="w-full max-w-sm h-full">
              <ConversationPanel
                messages={messages}
                liveInputDraft={liveInputDraft}
                liveOutputDraft={liveOutputDraft}
                state={assistantState}
                lipSyncRef={lipSyncRef}
                micLevelRef={micLevelRef}
                onQuickPrompt={(p) => {
                  handleSendText(p);
                  setMobilePanelOpen(false);
                }}
                onClearHistory={handleClearHistory}
                onNewConversation={handleNewConversation}
                onCloseMobile={() => setMobilePanelOpen(false)}
                isBusy={isBusyText && !isLiveConnected}
              />
            </div>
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
        onReloadDefaultVrm={handleReloadDefaultVrm}
      />
    </div>
  );
}
