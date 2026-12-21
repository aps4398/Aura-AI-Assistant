# AURA — 3D Holographic AI Assistant

AURA is a real-time, voice-interactive 3D holographic AI assistant powered by **Google Gemini Live API**, **Three.js**, **@pixiv/three-vrm**, and the **Web Audio API**.

## Features

- **Real-Time Voice Conversation**: Full-duplex streaming microphone audio (16 kHz PCM) and 24 kHz native Gemini speech responses over WebSocket with interruption/barge-in handling.
- **Audio-Driven Lip Sync**: Real-time Web Audio FFT + RMS vowel formant analysis driving smooth VRM mouth visemes (`aa`, `ih`, `ou`, `ee`, `oh`). Mouth remains strictly closed during silence and while only the user speaks.
- **VRM 1.0 & 0.x Avatar Support**: Drag-and-drop or upload any `.vrm` female humanoid avatar (or place `aura.vrm` in `public/models/`). Supports humanoid bone animation, randomized blinking, subtle eye gaze drift, breathing, idle head sway, and happy/neutral/relaxed/surprised expressions.
- **Holographic Visual Engine**: Precision-machined 3D emitter dais, rotating orbital data rings, 64 instanced audio-reactive equalizer bars, volumetric beam cone, scanning ring, floating particles, and custom GLSL holographic shaders. Includes a seamless holographic portrait projection when no `.vrm` file is loaded.
- **Gemini Live + Text + TTS**: Supports `gemini-4-live` for live voice, `gemini-helium` / `gemini-3.5-flash-lite` for typed multi-turn chat, and `gemini-3.8-flash-lite-tts` for spoken typed replies.
- **Multilingual Support**: English, Hindi, and bilingual mode.
- **Function Calling Tools**: Includes server-side tools for current date/time (`get_current_time`), facial expression changes (`set_assistant_expression`), and hologram visual adjustments (`adjust_hologram_setting`).
- **Secure Credential Architecture**: Permanent Gemini API keys remain exclusively on the backend server in environment variables—never exposed to browser code or client bundles.
- **Full Settings Panel**: Configure avatar scale/tint/opacity/glow, audio devices/volume/language/voice preset, AI model/personality prompt, particle density, bloom, quality, and FPS cap.

## Architecture

```text
Browser (React + Vite + Three.js + @pixiv/three-vrm + Web Audio API)
  ├── 3D Hologram Engine (custom GLSL shaders, emitter dais, VRM loader)
  ├── LipSyncEngine (24kHz AnalyserNode -> A/I/U/E/O visemes + spectrum)
  └── VoiceSessionManager (16kHz PCM mic capture + 24kHz gapless playback)
         │
         │  HTTPS REST (/api/*) & WebSocket (/ws/live)
         ▼
Backend Server
  ├── Live Preview Runtime: Node.js Express + ws (server.ts)
  └── Optional Local Python Backend: FastAPI (backend/)
         │
         │  Server-side GEMINI_API_KEY
         ▼
Google Gemini APIs
  ├── Gemini Live API (gemini-4-live, v1beta BidiGenerateContent)
  ├── Gemini Interactions API (gemini-helium, gemini-3.5-flash-lite)
  └── Gemini TTS (gemini-3.8-flash-lite-tts, 24kHz WAV)
```

> **Runtime Note**: The live full-stack preview runs on **Node.js Express + WebSocket (`server.ts`)** on port `3000` (required by this container environment). A matching Python **FastAPI** backend structure is also provided in `backend/` for local Python desktop deployments.

## Environment Configuration

Copy `.env.example` to `.env` (or configure secrets in your hosting environment):

```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
```

Never place `GEMINI_API_KEY` inside `VITE_*` variables or frontend code.

## Running Locally

### 1. Node.js Full-Stack Server (Recommended — Complete Live Audio Bridge)

**Ubuntu / Linux:**
```bash
npm install
cp .env.example .env
# Edit .env and set GEMINI_API_KEY
npm run dev
```

**Windows (PowerShell):**
```powershell
npm install
Copy-Item .env.example .env
# Edit .env and set GEMINI_API_KEY
npm run dev
```

Open `http://localhost:3000` in Chrome, Edge, or Firefox.

### 2. Production Build

```bash
npm run build
npm run start
```

### 3. Optional Python FastAPI Backend (`backend/`)

**Ubuntu / Linux:**
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload --port 8000
```

**Windows (PowerShell):**
```powershell
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
uvicorn app.main:app --reload --port 8000
```

Run backend unit tests:
```bash
pytest backend/tests
```

## Installing a VRM 1.0 Avatar

1. Obtain a compatible `.vrm` 1.0 or 0.x humanoid avatar (for example, exported from VRoid Studio).
2. Either:
   - **Drag and drop** the `.vrm` file directly onto the AURA 3D viewport,
   - Click **Load VRM** in the viewport corner or **Settings → Avatar → Upload VRM**, OR
   - Place the file at `public/models/aura.vrm` so AURA auto-loads it on startup.

## Conversation Memory

Conversation history and settings are stored in **local browser storage (`localStorage`)** for convenience across refreshes. Permanent multi-device cloud/database memory (such as SQLite or PostgreSQL) is not enabled in this build.

## Manual Testing Checklist

- [ ] App boots cleanly on `http://localhost:3000` with no console errors.
- [ ] `GET /api/health` returns `status: "ok"` and reports `geminiConfigured: true` when `GEMINI_API_KEY` is set.
- [ ] Default holographic female projection renders above the rotating dais with particles, beam cone, and scan ring.
- [ ] Dragging/uploading a `.vrm` file replaces the projection smoothly without rebuilding WebGL.
- [ ] Sending a typed message returns a real Gemini reply and speaks aloud via Gemini TTS with synchronized audio waveform and lip movement.
- [ ] Clicking **Start Voice** requests microphone permission, connects `/ws/live`, streams mic audio, plays back Gemini Live speech, and stops cleanly when **Stop** or **End Voice** is pressed.
- [ ] Muting mic/speaker and adjusting volume take effect immediately.
- [ ] Settings sliders (scale, transparency, glow, tint, particles, bloom, target FPS) update the live scene smoothly.
- [ ] Clearing or starting a new conversation resets message history cleanly.

## Troubleshooting

- **API Key Required banner**: Set `GEMINI_API_KEY` in Settings → Secrets (or `.env` locally) and restart the server.
- **Microphone denied / missing**: Grant microphone permission in browser site settings, or interact using the bottom text input bar.
- **WebGL unavailable**: Ensure GPU/hardware acceleration is enabled in your desktop browser settings.
- **VRM fails to load**: Verify the file is a valid `.vrm` (1.0 or 0.x) containing humanoid metadata.
