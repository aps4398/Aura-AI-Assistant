import os
from functools import lru_cache
from dotenv import load_dotenv

load_dotenv()


class Settings:
    def __init__(self) -> None:
        self.gemini_api_key: str = os.getenv("GEMINI_API_KEY", "").strip()
        raw_origins = os.getenv("AURA_ALLOWED_ORIGINS", "http://localhost:3000,http://localhost:5173")
        self.allowed_origins: list[str] = [o.strip() for o in raw_origins.split(",") if o.strip()]
        self.default_live_model: str = os.getenv("AURA_DEFAULT_LIVE_MODEL", "gemini-4-live")
        self.default_text_model: str = os.getenv("AURA_DEFAULT_TEXT_MODEL", "gemini-helium")
        self.default_tts_model: str = os.getenv("AURA_DEFAULT_TTS_MODEL", "gemini-3.8-flash-lite-tts")
        self.rate_limit_per_min: int = int(os.getenv("AURA_RATE_LIMIT_PER_MIN", "60"))


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
