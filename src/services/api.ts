import {
  ConversationMessage,
  HealthStatus,
  LanguagePreference,
  ModelOption,
  ResponseStyle,
  VoiceOption,
} from "../types/aura";

async function parseError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string; message?: string };
    return data.error || data.message || `Request failed with status ${res.status}.`;
  } catch (err) {
    console.warn("[AURA] Non-JSON error response received:", err);
    return `Request failed with status ${res.status}.`;
  }
}

export async function fetchHealth(): Promise<HealthStatus> {
  const res = await fetch("/api/health");
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function fetchModels(): Promise<ModelOption[]> {
  const res = await fetch("/api/models");
  if (!res.ok) throw new Error(await parseError(res));
  const data = (await res.json()) as { models: ModelOption[] };
  return data.models || [];
}

export async function fetchVoices(): Promise<VoiceOption[]> {
  const res = await fetch("/api/voices");
  if (!res.ok) throw new Error(await parseError(res));
  const data = (await res.json()) as { voices: VoiceOption[] };
  return data.voices || [];
}

export interface ChatRequest {
  message: string;
  history: ConversationMessage[];
  model: string;
  language: LanguagePreference;
  responseStyle: ResponseStyle;
  systemPrompt: string;
}

export interface ChatResponse {
  reply: string;
  model: string;
  timestamp: string;
}

export async function sendChatMessage(
  req: ChatRequest,
  signal?: AbortSignal
): Promise<ChatResponse> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: req.message,
      history: req.history
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({ role: m.role, content: m.content })),
      model: req.model,
      language: req.language,
      responseStyle: req.responseStyle,
      systemPrompt: req.systemPrompt,
    }),
    signal,
  });

  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return res.json();
}

export interface TtsResponse {
  audio: string; // base64 WAV
  mimeType: string;
  voice: string;
}

export async function synthesizeSpeech(
  text: string,
  voice: string,
  language: LanguagePreference,
  signal?: AbortSignal
): Promise<TtsResponse> {
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice, language }),
    signal,
  });

  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return res.json();
}
