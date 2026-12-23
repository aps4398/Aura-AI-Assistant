import dotenv from "dotenv";
dotenv.config();

import express, { Request, Response, NextFunction } from "express";
import http from "http";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { WebSocketServer, WebSocket } from "ws";
import {
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  FunctionDeclaration,
  Type,
  Behavior,
  ThinkingLevel,
  InteractionStatus,
} from "@google/genai";

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const STARTED_AT = Date.now();

// Ensure GEMINI_API_KEY is read strictly on the server
function getApiKey(): string {
  return (process.env.GEMINI_API_KEY || "").trim();
}

// Lazy module-scope clients so the server boots cleanly even before key inspection
const CLIENT_OPTIONS = {
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
};

let sharedAi: GoogleGenAI | null = null;
let liveAi: GoogleGenAI | null = null;
let audioAi: GoogleGenAI | null = null;

function ensureClients(): {
  ai: GoogleGenAI;
  live: GoogleGenAI;
  audio: GoogleGenAI;
} {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw Object.assign(
      new Error(
        "AURA AI voice and chat service credentials are not configured on the server."
      ),
      { status: 503, code: "MISSING_API_KEY" }
    );
  }
  if (!sharedAi) {
    sharedAi = new GoogleGenAI({ apiKey, ...CLIENT_OPTIONS });
  }
  if (!liveAi) {
    liveAi = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      ...CLIENT_OPTIONS,
    });
  }
  if (!audioAi) {
    audioAi = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      ...CLIENT_OPTIONS,
    });
  }
  return { ai: sharedAi, live: liveAi, audio: audioAi };
}

// Supported models registry (neutral AURA AI labels in UI; internal model IDs preserved)
const SUPPORTED_MODELS = [
  {
    id: "gemini-4-live",
    label: "AURA Voice Realtime",
    mode: "voice",
    description: "Real-time bidirectional voice & low-latency dialogue",
  },
  {
    id: "gemini-helium",
    label: "AURA Core",
    mode: "text",
    description: "Fast intelligent conversational text responses",
  },
  {
    id: "gemini-3.5-flash-lite",
    label: "AURA Core Lite",
    mode: "text",
    description: "Ultra-low latency lightweight text assistant",
  },
  {
    id: "gemini-3.8-flash-lite-tts",
    label: "AURA Speech Engine",
    mode: "tts",
    description: "Natural 24kHz speech synthesis for typed responses",
  },
] as const;

const ALLOWED_TEXT_MODELS = new Set(["gemini-helium", "gemini-3.5-flash-lite"]);
const ALLOWED_LIVE_MODELS = new Set(["gemini-4-live"]);
const ALLOWED_THINKING_LEVELS = new Set(["minimal", "low", "medium", "high"]);

const FALLBACK_VOICES = [
  {
    id: "Zephyr",
    display_name: "Zephyr",
    gender: "female",
    language_code: "en-US",
    description: "Warm, calm, clear conversational voice",
  },
  {
    id: "Kore",
    display_name: "Kore",
    gender: "female",
    language_code: "en-US",
    description: "Confident, composed, articulated voice",
  },
  {
    id: "Aoede",
    display_name: "Aoede",
    gender: "female",
    language_code: "en-US",
    description: "Bright, friendly, expressive voice",
  },
  {
    id: "Leda",
    display_name: "Leda",
    gender: "female",
    language_code: "en-US",
    description: "Soft, thoughtful, serene voice",
  },
  {
    id: "Puck",
    display_name: "Puck",
    gender: "male",
    language_code: "en-US",
    description: "Upbeat, energetic natural voice",
  },
  {
    id: "Charon",
    display_name: "Charon",
    gender: "male",
    language_code: "en-US",
    description: "Deep, grounded calm voice",
  },
];

// Rate limiter (simple sliding window per IP)
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQ = 60;

function rateLimit(req: Request, res: Response, next: NextFunction) {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return next();
  }
  bucket.count += 1;
  if (bucket.count > RATE_LIMIT_MAX_REQ) {
    res.status(429).json({
      error: "Too many requests. Please wait a moment and try again.",
      code: "RATE_LIMITED",
    });
    return;
  }
  next();
}

// Periodically prune expired rate-limit entries
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of rateBuckets.entries()) {
    if (now > val.resetAt) rateBuckets.delete(key);
  }
}, 120_000).unref();

// Active WebSocket live session tracking
interface ActiveLiveSession {
  id: string;
  createdAt: number;
  close: () => void;
}
const activeSessions = new Map<string, ActiveLiveSession>();

function formatUpstreamError(err: unknown): {
  status: number;
  code: string;
  message: string;
} {
  const raw = err as {
    status?: number;
    statusCode?: number;
    code?: string | number;
    message?: string;
  };
  const msg = String(raw?.message || "Unexpected server error.");
  const statusNum = Number(raw?.status || raw?.statusCode || 500);

  if (raw?.code === "MISSING_API_KEY") {
    return { status: 503, code: "MISSING_API_KEY", message: msg };
  }
  if (/API_KEY_INVALID|invalid api key/i.test(msg) || (statusNum === 400 && /key/i.test(msg))) {
    return {
      status: 400,
      code: "API_KEY_INVALID",
      message:
        "Server credentials were rejected. Please check your configuration in Settings > Secrets.",
    };
  }
  if (/PERMISSION_DENIED/i.test(msg) || statusNum === 403) {
    return {
      status: 403,
      code: "PERMISSION_DENIED",
      message:
        "AI service access was denied for the current credentials. Please verify Settings > Secrets.",
    };
  }
  if (/RESOURCE_EXHAUSTED|quota/i.test(msg) || statusNum === 429) {
    return {
      status: 429,
      code: "RESOURCE_EXHAUSTED",
      message:
        "Usage quota has been reached. Please wait briefly or update your service tier in Settings > Secrets.",
    };
  }
  if (/NOT_FOUND/i.test(msg) || statusNum === 404) {
    return {
      status: 404,
      code: "MODEL_NOT_FOUND",
      message: "The selected intelligence profile is unavailable. Choose another profile in Settings.",
    };
  }
  return {
    status: statusNum >= 400 && statusNum < 600 ? statusNum : 500,
    code: "UPSTREAM_ERROR",
    message: msg.slice(0, 300),
  };
}

// Language instruction helper
function buildSystemInstruction(
  basePrompt: string,
  language: string,
  responseStyle: string
): string {
  const parts: string[] = [];
  const trimmed = (basePrompt || "").trim().slice(0, 4000);
  if (trimmed) {
    parts.push(trimmed);
  } else {
    parts.push(
      "You are AURA, an advanced personal AI virtual assistant. Be intelligent, calm, professional, warm, concise, and helpful."
    );
  }

  if (language === "hi-IN") {
    parts.push("Respond naturally in Hindi (Devanagari script when written, natural spoken Hindi). Keep technical terms clear.");
  } else if (language === "bilingual") {
    parts.push("Support English and Hindi seamlessly, matching the language the user speaks or requests.");
  } else {
    parts.push("Respond in clear, natural English.");
  }

  if (responseStyle === "concise") {
    parts.push("Keep spoken answers concise and crisp (1-3 short sentences unless asked for detail).");
  } else if (responseStyle === "detailed") {
    parts.push("Provide thorough, structured explanations when answering complex questions.");
  } else {
    parts.push("Maintain a balanced conversational pace suitable for real-time voice dialogue.");
  }

  parts.push("Do not use markdown formatting like asterisks or hashtags when speaking aloud.");
  return parts.join("\n\n");
}

// Function calling tool declarations for Gemini Live
function buildLiveTools(isThinkingMode: boolean): FunctionDeclaration[] {
  const maybeNonBlocking = isThinkingMode ? { behavior: Behavior.NON_BLOCKING } : {};
  return [
    {
      name: "get_current_time",
      description:
        "Returns the current server date, day of week, and UTC/local time string when the user asks for the time or date.",
      ...maybeNonBlocking,
      parameters: {
        type: Type.OBJECT,
        properties: {
          timezone: {
            type: Type.STRING,
            description: "Optional IANA timezone name such as UTC, Asia/Kolkata, or America/Los_Angeles.",
          },
        },
      },
    },
    {
      name: "set_assistant_expression",
      description:
        "Changes AURA AI's facial expression on the 3D avatar to match the emotional tone of the conversation.",
      ...maybeNonBlocking,
      parameters: {
        type: Type.OBJECT,
        properties: {
          expression: {
            type: Type.STRING,
            description: "Expression preset: neutral, happy, sad, angry, relaxed, thinking, listening, or surprised.",
          },
        },
        required: ["expression"],
      },
    },
    {
      name: "adjust_hologram_setting",
      description:
        "Adjusts a visual parameter of AURA's 3D holographic projection when the user asks to change glow, transparency, or particles.",
      ...maybeNonBlocking,
      parameters: {
        type: Type.OBJECT,
        properties: {
          setting: {
            type: Type.STRING,
            description: "Setting key: glowIntensity, hologramOpacity, or particleDensity.",
          },
          value: {
            type: Type.NUMBER,
            description: "Normalized numeric value between 0.1 and 1.0.",
          },
        },
        required: ["setting", "value"],
      },
    },
  ];
}

function executeToolCall(
  name: string,
  args: Record<string, unknown>,
  clientWs: WebSocket
): Record<string, unknown> {
  if (name === "get_current_time") {
    const tz = typeof args.timezone === "string" && args.timezone.trim() ? args.timezone.trim() : "UTC";
    try {
      const formatted = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        dateStyle: "full",
        timeStyle: "medium",
      }).format(new Date());
      return { timezone: tz, currentTime: formatted, iso: new Date().toISOString() };
    } catch {
      return { timezone: "UTC", currentTime: new Date().toUTCString(), iso: new Date().toISOString() };
    }
  }
  if (name === "set_assistant_expression") {
    const allowed = new Set([
      "neutral",
      "happy",
      "sad",
      "angry",
      "relaxed",
      "thinking",
      "listening",
      "surprised",
    ]);
    const rawExpr = typeof args.expression === "string" ? args.expression.toLowerCase() : "neutral";
    const expression = allowed.has(rawExpr) ? rawExpr : "neutral";
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify({ type: "uiAction", action: "expression", value: expression }));
    }
    return { applied: true, expression };
  }
  if (name === "adjust_hologram_setting") {
    const allowed = new Set(["glowIntensity", "hologramOpacity", "particleDensity"]);
    const setting = typeof args.setting === "string" ? args.setting : "";
    const numVal = Number(args.value);
    if (!allowed.has(setting) || !Number.isFinite(numVal)) {
      return { applied: false, error: "Unsupported hologram parameter." };
    }
    const clamped = Math.min(1, Math.max(0.1, numVal));
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify({ type: "uiAction", action: "setting", setting, value: clamped }));
    }
    return { applied: true, setting, value: clamped };
  }
  return { error: `Unknown tool: ${name}` };
}

// Helper for Express 4/5 safe security headers
function applySecurityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
}

async function startServer() {
  const app = express();
  app.disable("x-powered-by");
  app.use(applySecurityHeaders);
  app.use((req: Request, res: Response, next: NextFunction) => {
    const lower = req.path.toLowerCase();
    if (lower.endsWith(".vrm") || lower.endsWith(".vrma")) {
      res.setHeader("Content-Type", "model/gltf-binary");
    }
    next();
  });
  app.use(express.json({ limit: "2mb" }));

  // --- Health & Metadata ---
  app.get("/api/health", (_req: Request, res: Response) => {
    const configured = Boolean(getApiKey());
    res.json({
      status: "ok",
      service: "AURA AI",
      aiConfigured: configured,
      geminiConfigured: configured,
      activeSessions: activeSessions.size,
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
      defaultLiveModel: "gemini-4-live",
      defaultTextModel: "gemini-helium",
      defaultTtsModel: "gemini-3.8-flash-lite-tts",
    });
  });

  app.get("/api/models", (_req: Request, res: Response) => {
    res.json({ models: SUPPORTED_MODELS });
  });

  app.get("/api/voices", rateLimit, async (_req: Request, res: Response) => {
    try {
      const { live } = ensureClients();
      const result = await live.voices.list({
        type: ["prebuilt"],
        page_size: 40,
      });
      const voices = (result.voices || []).map((v) => ({
        id: v.id,
        display_name: v.display_name || v.id,
        gender: v.gender || "neutral",
        language_code: v.language_code || "en-US",
        description: v.description || "",
      }));
      res.json({ voices: voices.length > 0 ? voices : FALLBACK_VOICES });
    } catch {
      // Return safe curated preset list if listing endpoint is temporarily unavailable
      res.json({ voices: FALLBACK_VOICES });
    }
  });

  // --- Text Chat via Interactions API ---
  app.post("/api/chat", rateLimit, async (req: Request, res: Response) => {
    try {
      const { ai } = ensureClients();
      const body = req.body || {};
      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!message) {
        res.status(400).json({ error: "Message text is required.", code: "INVALID_INPUT" });
        return;
      }
      if (message.length > 8000) {
        res.status(400).json({ error: "Message exceeds maximum length of 8000 characters.", code: "INVALID_INPUT" });
        return;
      }

      const requestedModel = typeof body.model === "string" ? body.model : "gemini-helium";
      const model = ALLOWED_TEXT_MODELS.has(requestedModel) ? requestedModel : "gemini-helium";
      const language = typeof body.language === "string" ? body.language : "en-US";
      const responseStyle = typeof body.responseStyle === "string" ? body.responseStyle : "balanced";
      const systemInstruction = buildSystemInstruction(
        typeof body.systemPrompt === "string" ? body.systemPrompt : "",
        language,
        responseStyle
      );

      // Build stateless multi-turn step array from sanitized history
      const rawHistory = Array.isArray(body.history) ? body.history.slice(-20) : [];
      const steps: Array<
        | { type: "user_input"; content: Array<{ type: "text"; text: string }> }
        | { type: "model_output"; content: Array<{ type: "text"; text: string }> }
      > = [];

      for (const item of rawHistory) {
        if (!item || typeof item.content !== "string" || !item.content.trim()) continue;
        const text = item.content.trim().slice(0, 4000);
        if (item.role === "user") {
          steps.push({ type: "user_input", content: [{ type: "text", text }] });
        } else if (item.role === "assistant") {
          steps.push({ type: "model_output", content: [{ type: "text", text }] });
        }
      }
      steps.push({ type: "user_input", content: [{ type: "text", text: message }] });

      const interaction = await ai.interactions.create({
        model,
        input: steps,
        system_instruction: systemInstruction,
        generation_config: {
          thinking_level: model === "gemini-3.5-flash-lite" ? "minimal" : "low",
        },
        store: false,
      });

      const reply = interaction.output_text?.trim() || "";
      if (!reply) {
        res.status(502).json({
          error: "AURA AI returned an empty response. Please try again.",
          code: "EMPTY_RESPONSE",
        });
        return;
      }

      res.json({
        reply,
        model,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      const formatted = formatUpstreamError(err);
      res.status(formatted.status).json({
        error: formatted.message,
        code: formatted.code,
      });
    }
  });

  // --- Gemini TTS Synthesis for Typed Responses ---
  app.post("/api/tts", rateLimit, async (req: Request, res: Response) => {
    try {
      const { audio } = ensureClients();
      const body = req.body || {};
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) {
        res.status(400).json({ error: "Text is required for speech synthesis.", code: "INVALID_INPUT" });
        return;
      }
      // Strip markdown artifacts and cap length for responsive synthesis
      const cleanText = text
        .replace(/[*_`#>]+/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 2000);

      const voice =
        typeof body.voice === "string" && /^[a-zA-Z0-9_-]{2,64}$/.test(body.voice)
          ? body.voice
          : "Zephyr";
      const language =
        body.language === "hi-IN" ? "hi-IN" : "en-US";

      const interaction = await audio.interactions.create({
        model: "gemini-3.8-flash-lite-tts",
        input: [
          {
            type: "text",
            text: cleanText,
            annotations: [
              {
                type: "speech_metadata",
                style: "Warm, calm, intelligent personal AI assistant speaking naturally",
              },
            ],
          },
        ],
        response_format: { type: "audio" },
        generation_config: {
          speech_config: [
            {
              language,
              voice,
            },
          ],
        },
        store: false,
      });

      const outAudio = interaction.output_audio;
      if (!outAudio?.data) {
        res.status(502).json({
          error: "Speech synthesis did not return audio data.",
          code: "EMPTY_AUDIO",
        });
        return;
      }

      res.json({
        audio: outAudio.data,
        mimeType: outAudio.mime_type || "audio/wav",
        voice,
      });
    } catch (err) {
      const formatted = formatUpstreamError(err);
      res.status(formatted.status).json({
        error: formatted.message,
        code: formatted.code,
      });
    }
  });

  // --- Serve Vite Dev Middleware or Static Production Build ---
  const distPath = path.resolve(process.cwd(), "dist");
  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get("*", (req: Request, res: Response) => {
      if (req.path.startsWith("/api/")) {
        res.status(404).json({ error: "API route not found." });
        return;
      }
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // --- Create HTTP Server & WebSocket Bridge for Gemini Live ---
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024, // 2 MB cap per WS frame
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = (() => {
      try {
        return new URL(req.url || "/", `http://${req.headers.host || "localhost"}`).pathname;
      } catch {
        return "";
      }
    })();

    if (pathname !== "/ws/live") {
      return; // Let Vite/other handlers manage non-/ws/live upgrades
    }

    // Same-host origin validation (compatible with reverse proxies / AI Studio preview)
    const origin = req.headers.origin;
    const host = (req.headers["x-forwarded-host"] || req.headers.host || "").toString().split(",")[0].trim();
    if (origin && host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== host && !/^localhost(:\d+)?$|^127\.0\.0\.1(:\d+)?$/.test(originHost)) {
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }
      } catch {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (clientWs) => {
    const sessionId = crypto.randomUUID();
    let liveSession: Awaited<ReturnType<GoogleGenAI["live"]["connect"]>> | null = null;
    let isClosing = false;
    let setupStarted = false;

    const sendSafe = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const cleanup = () => {
      if (isClosing) return;
      isClosing = true;
      activeSessions.delete(sessionId);
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore close errors on already-terminated upstream socket
        }
        liveSession = null;
      }
    };

    activeSessions.set(sessionId, {
      id: sessionId,
      createdAt: Date.now(),
      close: () => {
        cleanup();
        try {
          clientWs.close();
        } catch {
          // ignore
        }
      },
    });

    clientWs.on("message", async (rawData) => {
      if (isClosing) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        sendSafe({ type: "error", code: "INVALID_JSON", message: "Malformed WebSocket message." });
        return;
      }

      const msgType = msg.type;

      // 1. Initialize Gemini Live session
      if (msgType === "setup") {
        if (setupStarted) return;
        setupStarted = true;

        try {
          const { live } = ensureClients();
          const cfg = (msg.config || {}) as Record<string, unknown>;
          const requestedModel = typeof cfg.model === "string" ? cfg.model : "gemini-4-live";
          const model = ALLOWED_LIVE_MODELS.has(requestedModel) ? requestedModel : "gemini-4-live";
          const voiceName =
            typeof cfg.voiceName === "string" && /^[a-zA-Z0-9_-]{2,64}$/.test(cfg.voiceName)
              ? cfg.voiceName
              : "Zephyr";
          const language = typeof cfg.language === "string" ? cfg.language : "en-US";
          const responseStyle = typeof cfg.responseStyle === "string" ? cfg.responseStyle : "balanced";
          const systemInstruction = buildSystemInstruction(
            typeof cfg.systemPrompt === "string" ? cfg.systemPrompt : "",
            language,
            responseStyle
          );

          const rawThinking = typeof cfg.thinkingLevel === "string" ? cfg.thinkingLevel.toLowerCase() : "minimal";
          const thinkingLevelKey = ALLOWED_THINKING_LEVELS.has(rawThinking) ? rawThinking : "minimal";
          const useBackgroundThinking =
            thinkingLevelKey === "low" || thinkingLevelKey === "medium" || thinkingLevelKey === "high";

          const thinkingLevelEnum =
            thinkingLevelKey === "low"
              ? ThinkingLevel.LOW
              : thinkingLevelKey === "medium"
              ? ThinkingLevel.MEDIUM
              : thinkingLevelKey === "high"
              ? ThinkingLevel.HIGH
              : ThinkingLevel.MINIMAL;

          const tools = buildLiveTools(useBackgroundThinking);

          const session = await live.live.connect({
            model,
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction,
              tools: [{ functionDeclarations: tools }],
              ...(useBackgroundThinking
                ? { thinkingConfig: { thinkingLevel: thinkingLevelEnum } }
                : {}),
            },
            callbacks: {
              onmessage: (message: LiveServerMessage) => {
                if (isClosing) return;
                const sc = message.serverContent;

                // Forward input transcription (user speech)
                if (sc?.inputTranscription?.text) {
                  sendSafe({ type: "inputTranscript", text: sc.inputTranscription.text });
                }

                // Forward output transcription (AURA speech)
                if (sc?.outputTranscription?.text) {
                  sendSafe({ type: "outputTranscript", text: sc.outputTranscription.text });
                }

                // Forward 24kHz PCM audio chunks
                for (const part of sc?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendSafe({
                      type: "audio",
                      data: part.inlineData.data,
                      mimeType: part.inlineData.mimeType || "audio/pcm;rate=24000",
                    });
                  }
                }

                // Handle function calls
                for (const call of message.toolCall?.functionCalls ?? []) {
                  const args = (call.args || {}) as Record<string, unknown>;
                  const result = executeToolCall(call.name || "", args, clientWs);
                  sendSafe({
                    type: "toolCall",
                    name: call.name,
                    args,
                    result,
                  });
                  try {
                    session.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: call.name,
                          response: { result },
                        },
                      ],
                    });
                  } catch {
                    // ignore if closed
                  }
                }

                // Handle interruption / barge-in
                if (sc?.interrupted) {
                  sendSafe({ type: "interrupted" });
                }

                // Handle turn/interaction completion
                if (useBackgroundThinking && sc?.interactionStatus) {
                  if (sc.interactionStatus === InteractionStatus.IN_PROGRESS) {
                    sendSafe({ type: "status", state: "thinking" });
                  } else if (sc.interactionStatus === InteractionStatus.IDLE) {
                    sendSafe({ type: "turnComplete" });
                  }
                } else if (sc?.turnComplete) {
                  sendSafe({ type: "turnComplete" });
                }
              },
              onerror: (event: unknown) => {
                const errObj = event as { message?: string };
                sendSafe({
                  type: "error",
                  code: "LIVE_ERROR",
                  message: errObj?.message || "Gemini Live connection encountered an error.",
                });
              },
              onclose: (event: unknown) => {
                const closeEvent = event as { code?: number; reason?: string };
                if (!isClosing) {
                  sendSafe({
                    type: "closed",
                    code: closeEvent?.code || 1000,
                    reason: closeEvent?.reason || "Live session ended.",
                  });
                }
                cleanup();
              },
            },
          });

          if (isClosing) {
            try {
              session.close();
            } catch {
              // ignore
            }
            return;
          }

          liveSession = session;
          sendSafe({ type: "ready", sessionId, model, voiceName });
        } catch (err) {
          const formatted = formatUpstreamError(err);
          sendSafe({
            type: "error",
            code: formatted.code,
            message: formatted.message,
          });
          cleanup();
        }
        return;
      }

      if (!liveSession) return;

      // 2. Real-time 16kHz PCM audio chunk from browser microphone
      if (msgType === "audio" && typeof msg.data === "string" && msg.data.length > 0) {
        try {
          liveSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: "audio/pcm;rate=16000",
            },
          });
        } catch (err) {
          const formatted = formatUpstreamError(err);
          sendSafe({ type: "error", code: formatted.code, message: formatted.message });
        }
        return;
      }

      // 3. Inject text message into the live voice conversation
      if (msgType === "text" && typeof msg.text === "string" && msg.text.trim()) {
        try {
          liveSession.sendRealtimeInput({ text: msg.text.trim().slice(0, 4000) });
        } catch (err) {
          const formatted = formatUpstreamError(err);
          sendSafe({ type: "error", code: formatted.code, message: formatted.message });
        }
        return;
      }

      // 4. Mid-session system instruction update
      if (msgType === "contextUpdate" && typeof msg.systemPrompt === "string") {
        try {
          const sys = buildSystemInstruction(
            msg.systemPrompt,
            typeof msg.language === "string" ? msg.language : "en-US",
            typeof msg.responseStyle === "string" ? msg.responseStyle : "balanced"
          );
          if (typeof liveSession.sendContextUpdate === "function") {
            liveSession.sendContextUpdate({ systemInstruction: sys });
          }
        } catch {
          // Non-fatal if SDK version/session rejects mid-session update
        }
        return;
      }

      // 5. Close live session gracefully
      if (msgType === "stop") {
        cleanup();
        sendSafe({ type: "closed", code: 1000, reason: "Stopped by user." });
      }
    });

    clientWs.on("close", () => cleanup());
    clientWs.on("error", () => cleanup());
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`[AURA] Server listening on http://localhost:${PORT} (${isProduction ? "production" : "development"})`);
  });

  const shutdown = () => {
    for (const s of activeSessions.values()) s.close();
    wss.close();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

startServer().catch((err) => {
  console.error("[AURA] Failed to start server:", err);
  process.exit(1);
});
