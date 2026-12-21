import logging
import time
from typing import Any
from fastapi import Depends, FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .config import get_settings
from .gemini_service import GeminiService
from .security import check_rate_limit, require_gemini_key
from .session_manager import session_manager
from .websocket_manager import ws_manager

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("aura")

START_TIME = time.time()
settings = get_settings()

app = FastAPI(title="AURA Holographic AI Assistant API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


class HistoryItem(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=8000)
    history: list[HistoryItem] = Field(default_factory=list)
    model: str | None = None
    systemPrompt: str = ""
    language: str = "en-US"
    responseStyle: str = "balanced"


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    voice: str = "Zephyr"
    language: str = "en-US"


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "AURA FastAPI Backend",
        "geminiConfigured": bool(settings.gemini_api_key),
        "activeSessions": session_manager.active_count,
        "uptimeSeconds": int(time.time() - START_TIME),
        "defaultLiveModel": settings.default_live_model,
        "defaultTextModel": settings.default_text_model,
        "defaultTtsModel": settings.default_tts_model,
    }


@app.get("/api/models")
def list_models() -> dict[str, Any]:
    return {
        "models": [
            {"id": "gemini-4-live", "label": "Gemini 4 Live", "mode": "voice", "description": "Real-time bidirectional voice"},
            {"id": "gemini-helium", "label": "Gemini Helium", "mode": "text", "description": "Fast conversational chat"},
            {"id": "gemini-3.5-flash-lite", "label": "Gemini 3.5 Flash Lite", "mode": "text", "description": "Lightweight text"},
            {"id": "gemini-3.8-flash-lite-tts", "label": "Gemini 3.8 Flash Lite TTS", "mode": "tts", "description": "24kHz TTS"},
        ]
    }


@app.post("/api/chat", dependencies=[Depends(check_rate_limit)])
def chat(req: ChatRequest) -> dict[str, Any]:
    api_key = require_gemini_key()
    svc = GeminiService(api_key)
    try:
        reply = svc.chat(
            message=req.message.strip(),
            history=[h.model_dump() for h in req.history],
            system_prompt=req.systemPrompt,
            model=req.model,
        )
        return {"reply": reply, "model": req.model or settings.default_text_model}
    except Exception as exc:
        logger.exception("Chat error")
        raise HTTPException(status_code=502, detail=str(exc)[:300]) from exc


@app.post("/api/tts", dependencies=[Depends(check_rate_limit)])
def tts(req: TtsRequest) -> dict[str, Any]:
    api_key = require_gemini_key()
    svc = GeminiService(api_key)
    try:
        return svc.synthesize_speech(req.text, voice_name=req.voice)
    except Exception as exc:
        logger.exception("TTS error")
        raise HTTPException(status_code=502, detail=str(exc)[:300]) from exc


@app.websocket("/ws/live")
async def live_socket(ws: WebSocket) -> None:
    """WebSocket lifecycle endpoint for Gemini Live streaming sessions."""
    await ws_manager.connect(ws)
    session = session_manager.create(model=settings.default_live_model)
    try:
        while True:
            data = await ws.receive_json()
            msg_type = data.get("type")
            if msg_type == "setup":
                if not settings.gemini_api_key:
                    await ws_manager.send_json_safe(
                        ws,
                        {
                            "type": "error",
                            "code": "MISSING_API_KEY",
                            "message": "GEMINI_API_KEY is not configured on the FastAPI server.",
                        },
                    )
                    break
                await ws_manager.send_json_safe(
                    ws,
                    {
                        "type": "ready",
                        "sessionId": session.session_id,
                        "model": session.model,
                    },
                )
            elif msg_type == "stop":
                await ws_manager.send_json_safe(ws, {"type": "closed", "code": 1000, "reason": "Stopped by user."})
                break
    except WebSocketDisconnect:
        logger.info("Client disconnected: %s", session.session_id)
    finally:
        session_manager.remove(session.session_id)
        ws_manager.disconnect(ws)
