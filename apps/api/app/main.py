import hashlib
import logging
import os
import secrets
import time
from collections import OrderedDict, deque
from contextlib import asynccontextmanager
from threading import Lock
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.api.router import api_router
from app.core.config import settings
from app.core.logging import configure_logging
from app.core.middleware import RequestBodyLimitMiddleware
from app.core.security import CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE, decode_session_token
from app.db.session import SessionLocal
from app.services.llm_client import create_llm_client

configure_logging()
logger = logging.getLogger(__name__)
is_production = settings.app_env == "production"
is_desktop = os.environ.get("PERSONAL_AI_DESKTOP") == "1"


@asynccontextmanager
async def lifespan(application: FastAPI):
    has_chat_key = bool(settings.all_nvidia_api_keys)
    application.state.llm_client = create_llm_client() if has_chat_key else None
    try:
        yield
    finally:
        client = application.state.llm_client
        if client is not None:
            await client.close()


app = FastAPI(
    title="Personal AI Assistant API",
    version="0.1.0",
    debug=False,
    docs_url=None if is_production or is_desktop else "/docs",
    redoc_url=None if is_production or is_desktop else "/redoc",
    openapi_url=None if is_production or is_desktop else "/openapi.json",
    lifespan=lifespan,
)
app.add_middleware(RequestBodyLimitMiddleware)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.api_allowed_hosts)
_auth_attempts: OrderedDict[str, deque[float]] = OrderedDict()
_max_auth_attempt_keys = 10_000
_voice_attempts: OrderedDict[str, deque[float]] = OrderedDict()
_max_voice_attempt_keys = 10_000
_max_voice_attempts = settings.max_voice_requests_per_minute
_resource_attempts: OrderedDict[str, deque[float]] = OrderedDict()
_max_resource_attempt_keys = 20_000
_max_chat_requests_per_minute = settings.max_chat_requests_per_minute
_max_chat_requests_per_day = settings.max_chat_requests_per_day
_attempt_lock = Lock()


def no_store(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return response


def consume_rate_limit(key: str, maximum: int, window_seconds: int) -> int | None:
    """Return Retry-After when a bounded per-process rate limit is exhausted."""
    now = time.monotonic()
    with _attempt_lock:
        attempts = _resource_attempts.get(key)
        if attempts is None:
            if len(_resource_attempts) >= _max_resource_attempt_keys:
                _resource_attempts.popitem(last=False)
            attempts = deque()
            _resource_attempts[key] = attempts
        else:
            _resource_attempts.move_to_end(key)
        while attempts and now - attempts[0] >= window_seconds:
            attempts.popleft()
        if len(attempts) >= maximum:
            return max(1, int(window_seconds - (now - attempts[0])))
        attempts.append(now)
    return None


def request_identity(request: Request) -> tuple[str, str]:
    client_ip = request.client.host if request.client else "unknown"
    token = request.cookies.get(SESSION_COOKIE, "")
    session = decode_session_token(token) if token else None
    user_key = f"user:{session[0]}" if session else f"ip:{client_ip}"
    return user_key, f"ip:{client_ip}"


def throttled(message: str, retry_after: int) -> JSONResponse:
    logger.warning("security_event=rate_limited")
    return no_store(JSONResponse(
        status_code=429,
        content={"detail": message},
        headers={"Retry-After": str(retry_after)},
    ))


@app.middleware("http")
async def security_middleware(request: Request, call_next):
    is_unsafe_method = request.method not in {"GET", "HEAD", "OPTIONS"}
    if is_unsafe_method:
        origin = request.headers.get("origin")
        if origin is None and request.headers.get("referer"):
            parsed_referer = urlsplit(request.headers["referer"])
            origin = f"{parsed_referer.scheme}://{parsed_referer.netloc}"
        if origin is not None and origin.rstrip("/") not in settings.api_cors_origins:
            return no_store(JSONResponse(status_code=403, content={"detail": "Request origin is not allowed"}))

    auth_paths = {
        "/auth/login",
        "/auth/register",
        "/auth/password-reset/request",
        "/auth/password-reset/confirm",
    }
    auth_entrypoint = request.url.path in auth_paths
    if is_unsafe_method and not auth_entrypoint and request.cookies.get(SESSION_COOKIE):
        cookie_token = request.cookies.get(CSRF_COOKIE, "")
        header_token = request.headers.get(CSRF_HEADER, "")
        if not cookie_token or not header_token or not secrets.compare_digest(cookie_token, header_token):
            return no_store(JSONResponse(status_code=403, content={"detail": "CSRF validation failed"}))

    if request.url.path in auth_paths:
        client_ip = request.client.host if request.client else "unknown"
        now = time.monotonic()
        with _attempt_lock:
            attempts = _auth_attempts.get(client_ip)
            if attempts is None:
                if len(_auth_attempts) >= _max_auth_attempt_keys:
                    _auth_attempts.popitem(last=False)
                attempts = deque()
                _auth_attempts[client_ip] = attempts
            else:
                _auth_attempts.move_to_end(client_ip)
            while attempts and now - attempts[0] > 60:
                attempts.popleft()
            if len(attempts) >= 8:
                logger.warning("security_event=auth_rate_limited")
                return no_store(JSONResponse(status_code=429, content={"detail": "Too many authentication attempts. Wait one minute and retry."}))
            attempts.append(now)

    if request.url.path in {"/voice/voices", "/voice/transcribe", "/voice/synthesize", "/voice/cleanup", "/voice/reply"}:
        user_key, ip_key = request_identity(request)
        rate_key = hashlib.sha256(user_key.encode("utf-8")).hexdigest() if user_key.startswith("user:") else ip_key
        now = time.monotonic()
        with _attempt_lock:
            attempts = _voice_attempts.get(rate_key)
            if attempts is None:
                if len(_voice_attempts) >= _max_voice_attempt_keys:
                    _voice_attempts.popitem(last=False)
                attempts = deque()
                _voice_attempts[rate_key] = attempts
            else:
                _voice_attempts.move_to_end(rate_key)
            while attempts and now - attempts[0] > 60:
                attempts.popleft()
            if len(attempts) >= _max_voice_attempts:
                return throttled("Voice request limit reached. Wait a minute and retry.", 60)
            attempts.append(now)

    if request.method == "POST":
        user_key, ip_key = request_identity(request)
        path = request.url.path
        if (path == "/voice/reply" or (path.startswith("/conversations/") and path.endswith(("/messages", "/regenerate")))
                or (path.startswith("/call-sessions/") and path.endswith("/assist"))):
            limits = (
                (f"chat-minute:{user_key}", _max_chat_requests_per_minute, 60, "Chat limit reached. Wait before sending another message."),
                (f"chat-day:{user_key}", _max_chat_requests_per_day, 86_400, "Daily chat limit reached. Try again tomorrow."),
                (f"chat-ip-minute:{ip_key}", 30, 60, "Chat traffic from this network is temporarily limited."),
            )
        elif path == "/documents":
            limits = ((f"upload-hour:{user_key}", settings.max_upload_requests_per_hour, 3_600, "Upload limit reached. Try again later."),)
        elif path.startswith("/tools/"):
            limits = ((f"tool-minute:{user_key}", settings.max_tool_requests_per_minute, 60, "Tool request limit reached. Wait before retrying."),)
        else:
            limits = ()
        for key, maximum, window, message in limits:
            retry_after = consume_rate_limit(key, maximum, window)
            if retry_after is not None:
                return throttled(message, retry_after)
    return no_store(await call_next(request))


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.api_cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-CSRF-Token"],
)
app.include_router(api_router)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
    # FastAPI's default 422 body includes submitted values, which can echo passwords or private prompts.
    errors = [
        {"loc": error.get("loc", ()), "msg": error.get("msg", "Invalid value"), "type": error.get("type", "value_error")}
        for error in exc.errors()
    ]
    return no_store(JSONResponse(status_code=422, content={"detail": errors}))


@app.get("/health/live", tags=["operations"])
def liveness() -> dict:
    return {"status": "ok"}


@app.get("/health", tags=["operations"])
def health() -> dict:
    return {"status": "healthy"}


@app.get("/health/ready", tags=["operations"])
def readiness() -> dict:
    try:
        with SessionLocal() as db:
            db.execute(text("SELECT 1"))
    except Exception:
        return JSONResponse(status_code=503, content={"status": "unavailable", "dependency": "database"})
    return {"status": "ok", "database": "ready"}

