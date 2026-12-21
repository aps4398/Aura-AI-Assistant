import time
from collections import defaultdict
from fastapi import HTTPException, Request, status
from .config import get_settings

_buckets: dict[str, list[float]] = defaultdict(list)


def check_rate_limit(request: Request) -> None:
    settings = get_settings()
    ip = request.client.host if request.client else "unknown"
    now = time.time()
    window_start = now - 60.0
    timestamps = [t for t in _buckets[ip] if t > window_start]
    if len(timestamps) >= settings.rate_limit_per_min:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Rate limit exceeded. Please wait briefly and try again.",
        )
    timestamps.append(now)
    _buckets[ip] = timestamps


def require_gemini_key() -> str:
    key = get_settings().gemini_api_key
    if not key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GEMINI_API_KEY is not configured on the backend server.",
        )
    return key
