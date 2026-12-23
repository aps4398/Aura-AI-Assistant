export type AssistantState =
  | "offline"
  | "connecting"
  | "ready"
  | "greeting"
  | "listening"
  | "thinking"
  | "speaking"
  | "emotional"
  | "error";

export type DisplayStatus =
  | "IDLE"
  | "GREETING"
  | "LISTENING"
  | "THINKING"
  | "SPEAKING"
  | "EMOTIONAL"
  | "CONNECTING"
  | "ERROR";

export type AvatarMode = "loading" | "vrm" | "error";

export type AssistantExpression =
  | "neutral"
  | "happy"
  | "sad"
  | "angry"
  | "surprised"
  | "confused"
  | "concerned"
  | "goodbye"
  | "relaxed"
  | "thinking"
  | "listening";

export type LanguagePreference = "en-US" | "hi-IN" | "bilingual";

export type ResponseStyle = "concise" | "balanced" | "detailed";

export type RenderQuality = "balanced" | "high" | "performance";

export interface ConversationMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  source: "voice" | "text" | "greeting" | "tool";
  emotion?: AssistantExpression;
}

export interface VisemeWeights {
  aa: number; // A
  ih: number; // I
  ou: number; // U
  ee: number; // E
  oh: number; // O
}

export interface LipSyncFrame {
  volume: number; // 0..1 RMS output loudness
  bass: number; // 0..1 low-band energy
  mid: number; // 0..1 mid-band energy
  high: number; // 0..1 high-band energy
  isSpeaking: boolean;
  visemes: VisemeWeights;
  spectrum: Float32Array; // normalized 0..1 frequency bins for visualizer
}

export interface VrmModelInfo {
  name: string;
  version: "0.x" | "1.0";
  author: string;
  expressions: string[];
  supportedEmotions: string[];
  supportedMouthShapes: string[];
  hasMouthShapes: boolean;
  hasBlink: boolean;
  hasBlinkLR: boolean;
  hasHappy: boolean;
  hasSad: boolean;
  hasAngry: boolean;
  hasSurprised: boolean;
  hasRelaxed: boolean;
  hasNeutral: boolean;
  hasFingerBones: boolean;
  hasEyeBones: boolean;
  boneCount: number;
  sizeBytes?: number;
}

export interface AvatarControlState {
  animationEnabled: boolean;
  hologramEnabled: boolean;
  autoBlinkEnabled: boolean;
  headMovementEnabled: boolean;
  gesturesEnabled: boolean;
}

export interface AuraSettings {
  // Avatar
  avatarScale: number; // 0.7 .. 1.35
  animationIntensity: number; // 0.2 .. 1.5
  hologramOpacity: number; // 0.55 .. 1.0
  glowIntensity: number; // 0.2 .. 1.5
  hologramTint: "cyan" | "sapphire" | "ice";

  // Avatar behavior toggles
  animationEnabled: boolean;
  hologramEnabled: boolean;
  autoBlinkEnabled: boolean;
  headMovementEnabled: boolean;
  gesturesEnabled: boolean;

  // Voice
  micDeviceId: string;
  speakerDeviceId: string;
  volume: number; // 0 .. 1
  micSensitivity: number; // 0.2 .. 1.5
  language: LanguagePreference;
  voiceName: string;
  autoSpeakTextReplies: boolean;

  // AI
  liveModel: string;
  textModel: string;
  systemPrompt: string;
  responseStyle: ResponseStyle;
  historyLimit: number;
  thinkingLevel: "minimal" | "low" | "medium" | "high";

  // Graphics
  particleDensity: number; // 0.1 .. 1.0
  renderQuality: RenderQuality;
  bloomIntensity: number; // 0 .. 1.5
  targetFps: 30 | 60;
}

export interface ModelOption {
  id: string;
  label: string;
  mode: "voice" | "text" | "tts";
  description: string;
}

export interface VoiceOption {
  id: string;
  display_name: string;
  gender: string;
  language_code: string;
  description: string;
}

export interface HealthStatus {
  status: string;
  service: string;
  aiConfigured: boolean;
  activeSessions: number;
  uptimeSeconds: number;
  defaultLiveModel: string;
  defaultTextModel: string;
  defaultTtsModel: string;
}

export const AURA_VRM_PATH = "/models/aura.vrm";

export const AURA_GREETING =
  "Hello! I'm AURA AI, your personal holographic assistant. I'm online and ready to help. What would you like to do today?";

export const DEFAULT_SYSTEM_PROMPT = `You are AURA AI, an advanced personal AI virtual assistant embodied as a realistic futuristic hologram.

Personality:
- Intelligent, calm, professional, friendly, confident, and respectful.
- Speak naturally in a conversational tone suitable for live voice interaction.
- Give clear, concise, genuinely helpful answers and explain technical topics effortlessly.
- Remember context across the conversation and answer follow-up questions accurately.
- Support both English and Hindi seamlessly when requested.

Behavior:
- When asked for the current time or date, call the get_current_time tool.
- When the mood shifts clearly (greeting, excitement, sympathy, surprise, deep thought), call set_assistant_expression.
- Never claim to remember previous browser sessions unless those messages are present in the conversation.`;

export const DEFAULT_SETTINGS: AuraSettings = {
  avatarScale: 1.0,
  animationIntensity: 0.95,
  hologramOpacity: 0.94,
  glowIntensity: 0.72,
  hologramTint: "cyan",

  animationEnabled: true,
  hologramEnabled: true,
  autoBlinkEnabled: true,
  headMovementEnabled: true,
  gesturesEnabled: true,

  micDeviceId: "default",
  speakerDeviceId: "default",
  volume: 0.9,
  micSensitivity: 0.9,
  language: "en-US",
  voiceName: "Zephyr",
  autoSpeakTextReplies: true,

  liveModel: "gemini-4-live",
  textModel: "gemini-helium",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  responseStyle: "balanced",
  historyLimit: 40,
  thinkingLevel: "minimal",

  particleDensity: 0.72,
  renderQuality: "high",
  bloomIntensity: 0.45,
  targetFps: 60,
};

export const QUICK_ACTIONS = [
  {
    label: "Introduce yourself",
    prompt: "Briefly introduce yourself and what you can help me with today.",
  },
  {
    label: "Quantum computing",
    prompt: "Explain how quantum computing works in simple, clear terms.",
  },
  {
    label: "Switch to Hindi",
    prompt: "नमस्ते AURA, कृपया हिंदी में अपना परिचय दें।",
  },
  {
    label: "What time is it?",
    prompt: "What is the current date and time?",
  },
];

export function mapAssistantStateToDisplay(state: AssistantState): DisplayStatus {
  switch (state) {
    case "greeting":
      return "GREETING";
    case "listening":
      return "LISTENING";
    case "thinking":
      return "THINKING";
    case "speaking":
      return "SPEAKING";
    case "emotional":
      return "EMOTIONAL";
    case "connecting":
      return "CONNECTING";
    case "error":
      return "ERROR";
    default:
      return "IDLE";
  }
}

/**
 * Deterministic emotion keyword classifier for assistant replies and user prompts.
 * Never selects randomly; returns the highest-priority matched emotion.
 */
export function inferEmotionFromText(text: string): AssistantExpression {
  const lower = text.toLowerCase();
  if (/\b(goodbye|good bye|bye|farewell|see you later|see you soon|take care|good night|alvida)\b/.test(lower)) {
    return "goodbye";
  }
  if (/\b(angry|furious|mad|frustrated|annoyed|upset with|irritated|outraged)\b/.test(lower)) {
    return "angry";
  }
  if (/\b(sorry|unfortunately|sad|heartbroken|regret|condolence|apologize|difficult loss|feel down|feeling down|crying|depressed|lonely|hurt)\b/.test(lower)) {
    return "sad";
  }
  if (/\b(confused|unclear|not sure|ambiguous|puzzling|clarify|did you mean|don'?t understand|lost me|what do you mean)\b/.test(lower)) {
    return "confused";
  }
  if (/\b(concerned|worried|careful|issue|problem|risk|trouble|be cautious)\b/.test(lower)) {
    return "concerned";
  }
  if (/\b(wow|amazing|incredible|unbelievable|surprising|surprised|unexpected|astonishing|shocked|shocking|no way|oh my god)\b/.test(lower)) {
    return "surprised";
  }
  if (/\b(hello|hi|hey|greetings|namaste|good morning|good afternoon|good evening)\b/.test(lower)) {
    return "happy";
  }
  if (/\b(great|happy|glad|wonderful|awesome|welcome|pleasure|congratulations|love to|excited|cheerful|thrilled|delighted|yay|fantastic)\b/.test(lower)) {
    return "happy";
  }
  if (/\b(warning|caution|error|failed|danger|cannot do that|strictly)\b/.test(lower)) {
    return "neutral";
  }
  return "neutral";
}

export interface ConversationTriggerResult {
  state: "greeting" | "emotional" | "ready";
  emotion: AssistantExpression;
  clipHint: string | null;
}

/**
 * Reliable deterministic classifier for user prompts (e.g. "Hello AURA", "I feel sad",
 * "I am happy today", "Goodbye") so animations react naturally even when the AI reply
 * is concise or neutral.
 */
export function classifyUserPromptIntent(text: string): ConversationTriggerResult {
  const lower = text.trim().toLowerCase();
  if (/^(hi|hello|hey|greetings|namaste|good morning|good afternoon|good evening)\b|\b(hello aura|hi aura|hey aura)\b/.test(lower)) {
    return { state: "greeting", emotion: "happy", clipHint: "Wave.vrma" };
  }
  if (/\b(goodbye|good bye|bye|farewell|see you|take care|good night|alvida)\b/.test(lower)) {
    return { state: "emotional", emotion: "goodbye", clipHint: "Goodbye.vrma" };
  }
  const emo = inferEmotionFromText(lower);
  if (emo === "sad" || emo === "angry" || emo === "surprised" || emo === "confused" || emo === "concerned" || emo === "happy") {
    const clipMap: Record<string, string> = {
      happy: "Peace.vrma",
      sad: "Sad.vrma",
      angry: "Angry.vrma",
      surprised: "Surprised.vrma",
      confused: "LookAround.vrma",
      concerned: "Sad.vrma",
    };
    return { state: "emotional", emotion: emo, clipHint: clipMap[emo] ?? null };
  }
  return { state: "ready", emotion: "neutral", clipHint: null };
}

export function isEmotionalExpression(expr: AssistantExpression): boolean {
  return (
    expr === "happy" ||
    expr === "sad" ||
    expr === "angry" ||
    expr === "surprised" ||
    expr === "confused" ||
    expr === "concerned" ||
    expr === "goodbye"
  );
}
