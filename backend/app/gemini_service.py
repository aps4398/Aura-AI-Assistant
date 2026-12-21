import base64
from typing import Any
from google import genai
from google.genai import types
from .config import get_settings


class GeminiService:
    """Server-side wrapper around the official google-genai Python SDK."""

    def __init__(self, api_key: str) -> None:
        self.client = genai.Client(api_key=api_key)
        self.settings = get_settings()

    def chat(
        self,
        message: str,
        history: list[dict[str, str]],
        system_prompt: str,
        model: str | None = None,
    ) -> str:
        chosen_model = model or self.settings.default_text_model
        contents: list[types.Content] = []
        for item in history[-20:]:
            role = "user" if item.get("role") == "user" else "model"
            text = (item.get("content") or "").strip()
            if text:
                contents.append(types.Content(role=role, parts=[types.Part.from_text(text=text)]))
        contents.append(types.Content(role="user", parts=[types.Part.from_text(text=message)]))

        response = self.client.models.generate_content(
            model=chosen_model,
            contents=contents,
            config=types.GenerateContentConfig(
                system_instruction=system_prompt or "You are AURA, a helpful personal AI assistant."
            ),
        )
        return (response.text or "").strip()

    def synthesize_speech(self, text: str, voice_name: str = "Zephyr") -> dict[str, Any]:
        response = self.client.models.generate_content(
            model=self.settings.default_tts_model,
            contents=text[:2000],
            config=types.GenerateContentConfig(
                response_modalities=["AUDIO"],
                speech_config=types.SpeechConfig(
                    voice_config=types.VoiceConfig(
                        prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice_name)
                    )
                ),
            ),
        )
        for cand in response.candidates or []:
            for part in (cand.content.parts if cand.content else []):
                if part.inline_data and part.inline_data.data:
                    encoded = base64.b64encode(part.inline_data.data).decode("ascii")
                    return {
                        "audio": encoded,
                        "mimeType": part.inline_data.mime_type or "audio/wav",
                        "voice": voice_name,
                    }
        raise RuntimeError("No audio returned by Gemini TTS.")
