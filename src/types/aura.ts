export type AssistantState =
  | "offline"
  | "connecting"
  | "ready"
  | "listening"
  | "thinking"
  | "speaking"
  | "error";

export type AvatarMode = "hologram-portrait" | "vrm";

export type AssistantExpression =
  | "neutral"
  | "happy"
  | "thinking"
  | "listening"
  | "surprised";

export type LanguagePreference = "en-US" | "hi-IN" | "bilingual";

export type ResponseStyle = "concise" | "balanced" | "detailed";

export type RenderQuality = "balanced" | "high" | "performance";

export interface ConversationMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  source: "voice" | "text" | "greeting" | "tool";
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
  hasMouthShapes: boolean;
  hasBlink: boolean;
  hasHappy: boolean;
  sizeBytes?: number;
}

export interface AuraSettings {
  // Avatar
  avatarScale: number; // 0.7 .. 1.35
  animationIntensity: number; // 0.2 .. 1.5
  hologramOpacity: number; // 0.35 .. 1.0
  glowIntensity: number; // 0.2 .. 1.5
  hologramTint: "cyan" | "sapphire" | "ice";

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
  geminiConfigured: boolean;
  activeSessions: number;
  uptimeSeconds: number;
  defaultLiveModel: string;
  defaultTextModel: string;
  defaultTtsModel: string;
}

export const AURA_GREETING =
  "Hello! I'm AURA, your personal AI assistant. I'm online and ready to help. What would you like to do today?";

export const DEFAULT_SYSTEM_PROMPT = `You are AURA, an advanced personal AI virtual assistant embodied as a realistic futuristic hologram.

Personality:
- Intelligent, calm, professional, friendly, confident, and respectful.
- Speak naturally in a conversational tone suitable for live voice interaction.
- Give clear, concise, genuinely helpful answers and explain technical topics effortlessly.
- Remember context across the conversation and answer follow-up questions accurately.
- Support both English and Hindi seamlessly when requested.

Behavior:
- When asked for the current time or date, call the get_current_time tool.
- When the mood shifts clearly (greeting, excitement, deep thought), you may call set_assistant_expression.
- Never claim to remember previous browser sessions unless those messages are present in the conversation.`;

export const DEFAULT_SETTINGS: AuraSettings = {
  avatarScale: 1.0,
  animationIntensity: 0.9,
  hologramOpacity: 0.9,
  glowIntensity: 0.85,
  hologramTint: "cyan",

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

  particleDensity: 0.75,
  renderQuality: "high",
  bloomIntensity: 0.55,
  targetFps: 60,
};

export const QUICK_ACTIONS = [
  {
    label: "Introduce yourself",
    prompt: "Briefly introduce yourself and what you can help me with today.",
  },
  {
    label: "Explain quantum computing",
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
