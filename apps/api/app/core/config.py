import json
import os
import re
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

CONFIG_ENV_FILE = (
    None
    if os.environ.get("PERSONAL_AI_DESKTOP") == "1"
    else next(
        (candidate for parent in Path(__file__).resolve().parents if (candidate := parent / ".env").is_file()),
        None,
    )
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=CONFIG_ENV_FILE, env_file_encoding="utf-8-sig", extra="ignore", case_sensitive=False)

    app_env: Literal["development", "test", "production"] = "development"
    secret_key: str = "development-only-secret-key-change-before-production-123456"
    database_url: str = "postgresql+psycopg://assistant:assistant@localhost:5432/personal_assistant"
    nvidia_api_key: str | None = None
    nvidia_api_keys: str | None = Field(default=None, max_length=50_000)
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1"
    openai_api_key: str | None = None
    openai_api_keys: str | None = Field(default=None, max_length=50_000)
    openai_base_url: str = "https://api.openai.com/v1"
    google_api_key: str | None = None
    google_api_keys: str | None = Field(default=None, max_length=50_000)
    google_base_url: str = "https://generativelanguage.googleapis.com/v1beta/openai/"
    freellmapi_api_key: str | None = None
    freellmapi_api_keys: str | None = Field(default=None, max_length=50_000)
    freellmapi_base_url: str = "http://127.0.0.1:31415/v1"
    omniroute_api_key: str | None = None
    omniroute_api_keys: str | None = Field(default=None, max_length=50_000)
    omniroute_base_url: str = "http://127.0.0.1:20128/v1"
    iteracompute_api_key: str | None = None
    iteracompute_api_keys: str | None = Field(default=None, max_length=50_000)
    iteracompute_model: str | None = None
    nvidia_model: str | None = "meta/muse-glimmer-30b"
    nvidia_vision_model: str | None = None
    nvidia_asr_url: str = "https://71203149-d3b7-4460-8231-1be2543a1fca.invocation.api.nvcf.nvidia.com/v1/audio/transcriptions"
    nvidia_tts_base_url: str = "https://877104f7-e885-42b9-8de8-f6e4c6303969.invocation.api.nvcf.nvidia.com/v1/audio"
    nvidia_riva_server: str = "grpc.nvcf.nvidia.com:443"
    nvidia_whisper_function_id: str = "b702f636-f60c-4a3d-a6f4-f3568c13bd7d"
    nvidia_asr_language: str = "multi"
    app_public_url: str = "http://localhost:3001"
    password_reset_token_ttl_minutes: int = Field(default=30, ge=5, le=120)
    smtp_host: str | None = None
    smtp_port: int = Field(default=587, ge=1, le=65_535)
    smtp_username: str | None = None
    smtp_password: SecretStr | None = None
    smtp_from_email: str | None = None
    smtp_use_ssl: bool = False
    smtp_starttls: bool = True
    smtp_timeout_seconds: int = Field(default=10, ge=1, le=30)
    api_cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:3001", "http://127.0.0.1:3001"]
    )
    api_allowed_hosts: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["localhost", "127.0.0.1", "testserver", "api"]
    )
    auth_cookie_secure: bool = False
    auth_cookie_samesite: Literal["lax", "strict"] = "lax"
    auth_session_ttl_hours: int = Field(default=12, ge=1, le=168)
    max_upload_bytes: int = Field(default=1_048_576, ge=1_024, le=10_485_760)
    voice_max_upload_bytes: int = Field(default=2_097_152, ge=1_024, le=10_485_760)
    max_chat_requests_per_minute: int = Field(default=10, ge=1, le=120)
    max_chat_requests_per_day: int = Field(default=100, ge=1, le=10_000)
    max_tool_requests_per_minute: int = Field(default=30, ge=1, le=600)
    max_upload_requests_per_hour: int = Field(default=20, ge=1, le=1_000)
    max_voice_requests_per_minute: int = Field(default=20, ge=1, le=240)
    max_document_count: int = Field(default=100, ge=1, le=10_000)
    max_document_storage_bytes: int = Field(default=26_214_400, ge=1_048_576, le=1_073_741_824)
    llm_max_output_tokens: int = Field(default=2_048, ge=64, le=4_096)
    default_timezone: str = "Asia/Kolkata"

    @property
    def default_model(self) -> str | None:
        active = [name for name, (keys, _) in self.llm_provider_configs.items() if keys]
        if active == ["IteraCompute"] and self.iteracompute_model:
            return f"iteracompute::{self.iteracompute_model}"
        if active and "NVIDIA" not in active:
            return None
        return self.nvidia_model

    @property
    def all_nvidia_api_keys(self) -> list[str]:
        """Support a key pool while preserving the existing single-key setting."""
        return self._split_api_keys(self.nvidia_api_keys, self.nvidia_api_key)

    @staticmethod
    def _split_api_keys(*values: str | None) -> list[str]:
        keys: list[str] = []
        for value in values:
            if not value:
                continue
            for key in value.replace("\r", "\n").replace(";", "\n").replace(",", "\n").splitlines():
                normalized = key.strip()
                if normalized and normalized not in keys:
                    keys.append(normalized)
        return keys[:10]

    @property
    def llm_provider_configs(self) -> dict[str, tuple[list[str], str]]:
        return {
            "NVIDIA": (self.all_nvidia_api_keys, self.nvidia_base_url),
            "OpenAI": (self._split_api_keys(self.openai_api_keys, self.openai_api_key), self.openai_base_url),
            "Google": (self._split_api_keys(self.google_api_keys, self.google_api_key), self.google_base_url),
            "FreeLLMAPI": (self._split_api_keys(self.freellmapi_api_keys, self.freellmapi_api_key), self.freellmapi_base_url),
            "OmniRoute": (self._split_api_keys(self.omniroute_api_keys, self.omniroute_api_key), self.omniroute_base_url),
            "IteraCompute": (
                self._split_api_keys(self.iteracompute_api_keys, self.iteracompute_api_key),
                "https://api.iteracompute.com/v1",
            ),
        }

    @property
    def password_reset_email_configured(self) -> bool:
        return bool(
            self.smtp_host
            and self.smtp_username
            and self.smtp_password
            and self.smtp_password.get_secret_value()
            and self.smtp_from_email
            and (self.smtp_use_ssl or self.smtp_starttls)
        )

    @field_validator("app_public_url")
    @classmethod
    def validate_app_public_url(cls, value: str) -> str:
        normalized = value.strip().rstrip("/")
        parsed = urlsplit(normalized)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.path
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("APP_PUBLIC_URL must be an HTTP(S) origin without a path, query, or fragment")
        return normalized

    @field_validator("smtp_host")
    @classmethod
    def validate_smtp_host(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip().lower()
        if not normalized:
            return None
        if not re.fullmatch(r"(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", normalized):
            raise ValueError("SMTP_HOST must be a DNS hostname or IP address")
        return normalized

    @field_validator("smtp_username")
    @classmethod
    def normalize_smtp_username(cls, value: str | None) -> str | None:
        normalized = value.strip() if value is not None else None
        return normalized or None

    @field_validator("smtp_password", mode="before")
    @classmethod
    def empty_smtp_password_is_unset(cls, value: SecretStr | str | None) -> SecretStr | str | None:
        if isinstance(value, SecretStr) and value.get_secret_value() == "":
            return None
        if value == "":
            return None
        return value

    @field_validator("smtp_from_email")
    @classmethod
    def validate_smtp_from_email(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        if not normalized:
            return None
        if not re.fullmatch(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+", normalized):
            raise ValueError("SMTP_FROM_EMAIL must be a single email address")
        return normalized

    @field_validator("api_cors_origins", mode="before")
    @classmethod
    def validate_cors_origins(cls, values: list[str] | str) -> list[str]:
        if isinstance(values, str):
            raw = values.strip()
            if raw.startswith("["):
                try:
                    values = json.loads(raw)
                except json.JSONDecodeError as exc:
                    raise ValueError("API_CORS_ORIGINS must be a JSON list or comma-separated origins") from exc
                if not isinstance(values, list) or not all(isinstance(item, str) for item in values):
                    raise ValueError("API_CORS_ORIGINS must contain only string origins")
            else:
                values = raw.split(",")
        if not values:
            raise ValueError("Configure at least one browser origin in API_CORS_ORIGINS")
        normalized: list[str] = []
        for value in values:
            origin = value.strip().rstrip("/")
            parsed = urlsplit(origin)
            if (
                origin == "*"
                or parsed.scheme not in {"http", "https"}
                or not parsed.netloc
                or parsed.path
                or parsed.query
                or parsed.fragment
                or parsed.username
                or parsed.password
            ):
                raise ValueError("API_CORS_ORIGINS must contain explicit HTTP(S) origins without paths")
            normalized.append(origin)
        return list(dict.fromkeys(normalized))

    @field_validator("api_allowed_hosts", mode="before")
    @classmethod
    def validate_allowed_hosts(cls, values: list[str] | str) -> list[str]:
        if isinstance(values, str):
            raw = values.strip()
            if raw.startswith("["):
                try:
                    values = json.loads(raw)
                except json.JSONDecodeError as exc:
                    raise ValueError("API_ALLOWED_HOSTS must be a JSON list or comma-separated host names") from exc
                if not isinstance(values, list) or not all(isinstance(item, str) for item in values):
                    raise ValueError("API_ALLOWED_HOSTS must contain only strings")
            else:
                values = raw.split(",")
        hosts: list[str] = []
        for value in values:
            host = value.strip().rstrip(".").lower()
            if not host or not re.fullmatch(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*", host):
                raise ValueError("API_ALLOWED_HOSTS must contain exact DNS names or IPv4 addresses, without ports or wildcards")
            hosts.append(host)
        if not hosts or "*" in hosts:
            raise ValueError("Configure explicit API_ALLOWED_HOSTS; wildcards are not allowed")
        return list(dict.fromkeys(hosts))

    @model_validator(mode="after")
    def validate_production_secrets(self) -> "Settings":
        if len(self.secret_key) < 32:
            raise ValueError("SECRET_KEY must contain at least 32 characters")
        if self.app_env.lower() == "production" and self.secret_key.lower().startswith(("development-only", "replace-with", "change-me")):
            raise ValueError("Set a unique SECRET_KEY before production")
        if self.app_env.lower() == "production" and not self.auth_cookie_secure:
            raise ValueError("AUTH_COOKIE_SECURE must be true in production")
        if self.app_env == "production" and self.auth_cookie_samesite != "strict":
            raise ValueError("AUTH_COOKIE_SAMESITE must be strict in production")
        if self.app_env == "production":
            database = urlsplit(self.database_url)
            if not database.scheme.startswith("postgresql") or not database.password or len(database.password) < 24 or database.password.lower() == "assistant":
                raise ValueError("Production requires PostgreSQL with a unique database password of at least 24 characters")
            if any(urlsplit(origin).scheme != "https" for origin in self.api_cors_origins):
                raise ValueError("Production browser origins must use HTTPS")
            if any(host in {"localhost", "127.0.0.1", "testserver"} for host in self.api_allowed_hosts):
                raise ValueError("Production API_ALLOWED_HOSTS must contain only deployment host names")
            if urlsplit(self.app_public_url).scheme != "https":
                raise ValueError("APP_PUBLIC_URL must use HTTPS in production")
            if not self.password_reset_email_configured:
                raise ValueError("Configure authenticated TLS SMTP settings before production")
        if self.smtp_use_ssl and self.smtp_starttls:
            raise ValueError("Choose either SMTP_USE_SSL or SMTP_STARTTLS, not both")

        self._validate_provider_url(
            self.nvidia_base_url,
            allowed_hosts={"integrate.api.nvidia.com"},
            name="NVIDIA_BASE_URL",
        )
        self._validate_provider_url(self.openai_base_url, {"api.openai.com"}, "OPENAI_BASE_URL")
        self._validate_provider_url(
            self.google_base_url,
            {"generativelanguage.googleapis.com"},
            "GOOGLE_BASE_URL",
        )
        parsed_local_gateway = urlsplit(self.freellmapi_base_url)
        if not (
            parsed_local_gateway.scheme == "https"
            or (
                parsed_local_gateway.scheme == "http"
                and parsed_local_gateway.hostname in {"127.0.0.1", "localhost", "::1"}
            )
        ):
            raise ValueError("FREELLMAPI_BASE_URL must use HTTPS or a loopback HTTP address")
        parsed_omniroute = urlsplit(self.omniroute_base_url)
        if not (
            parsed_omniroute.scheme == "https"
            or (
                parsed_omniroute.scheme == "http"
                and parsed_omniroute.hostname in {"127.0.0.1", "localhost", "::1"}
            )
        ):
            raise ValueError("OMNIROUTE_BASE_URL must use HTTPS or a loopback HTTP address")
        self._validate_provider_url(
            self.nvidia_asr_url,
            allowed_hosts=set(),
            name="NVIDIA_ASR_URL",
        )
        self._validate_provider_url(
            self.nvidia_tts_base_url,
            allowed_hosts=set(),
            name="NVIDIA_TTS_BASE_URL",
        )
        return self


    @staticmethod
    def _validate_provider_url(
        value: str,
        allowed_hosts: set[str],
        name: str,
    ) -> None:
        try:
            parsed = urlsplit(value)
            host = parsed.hostname.lower() if parsed.hostname else ""
            port = parsed.port
        except ValueError as exc:
            raise ValueError(
                f"{name} must be a valid HTTPS provider endpoint"
            ) from exc

        is_nvcf = host.endswith(
            ".invocation.api.nvcf.nvidia.com"
        )
        if (
            parsed.scheme != "https"
            or not host
            or (host not in allowed_hosts and not is_nvcf)
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
            or port not in {None, 443}
        ):
            raise ValueError(f"{name} must use HTTPS")

settings = Settings()
