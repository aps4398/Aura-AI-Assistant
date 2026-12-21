import time
import uuid
from dataclasses import dataclass, field


@dataclass
class AuraSession:
    session_id: str
    created_at: float = field(default_factory=time.time)
    model: str = "gemini-4-live"
    voice_name: str = "Zephyr"


class SessionManager:
    def __init__(self) -> None:
        self._sessions: dict[str, AuraSession] = {}

    def create(self, model: str = "gemini-4-live", voice_name: str = "Zephyr") -> AuraSession:
        sid = str(uuid.uuid4())
        session = AuraSession(session_id=sid, model=model, voice_name=voice_name)
        self._sessions[sid] = session
        return session

    def remove(self, session_id: str) -> None:
        self._sessions.pop(session_id, None)

    @property
    def active_count(self) -> int:
        return len(self._sessions)


session_manager = SessionManager()
