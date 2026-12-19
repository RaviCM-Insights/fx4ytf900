import re
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


def reject_nul(value: str) -> str:
    if "\x00" in value:
        raise ValueError("Text cannot contain NUL characters")
    return value


class AuthInput(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=12, max_length=256)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        normalized = reject_nul(value).strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", normalized):
            raise ValueError("Enter a valid email address")
        return normalized


class PasswordResetRequestInput(BaseModel):
    email: str = Field(min_length=3, max_length=320)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        normalized = reject_nul(value).strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", normalized):
            raise ValueError("Enter a valid email address")
        return normalized


class PasswordResetConfirmInput(BaseModel):
    token: str = Field(min_length=32, max_length=128)
    password: str = Field(min_length=12, max_length=256)
    confirm_password: str = Field(min_length=12, max_length=256)

    @field_validator("token")
    @classmethod
    def validate_token(cls, value: str) -> str:
        if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", value):
            raise ValueError("Reset link is invalid or expired")
        return value

    @model_validator(mode="after")
    def passwords_must_match(self) -> "PasswordResetConfirmInput":
        if self.password != self.confirm_password:
            raise ValueError("Passwords do not match")
        return self


class DeleteAccountInput(BaseModel):
    password: str = Field(min_length=12, max_length=256)


class SpeechVoice(BaseModel):
    id: str
    language: str
    label: str


class SpeechVoiceOptions(BaseModel):
    languages: list[str]
    voices: list[SpeechVoice]


class VoiceSynthesisInput(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    language: str = Field(min_length=2, max_length=16, pattern=r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})+$")
    voice: str | None = Field(default=None, min_length=1, max_length=120)

    @field_validator("text")
    @classmethod
    def trim_voice_text(cls, value: str) -> str:
        value = reject_nul(value).strip()
        if not value:
            raise ValueError("Text to speak cannot be empty")
        return value

    @field_validator("language")
    @classmethod
    def normalize_voice_language(cls, value: str) -> str:
        return reject_nul(value).strip()

    @field_validator("voice")
    @classmethod
    def trim_voice_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = reject_nul(value).strip()
        return normalized or None


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    email: str
    created_at: datetime


class ConversationCreate(BaseModel):
    title: str = Field(default="New conversation", min_length=1, max_length=160)

    @field_validator("title")
    @classmethod
    def trim_title(cls, value: str) -> str:
        value = reject_nul(value).strip()
        if not value:
            raise ValueError("Title cannot be empty")
        return value


class ConversationRename(BaseModel):
    title: str = Field(min_length=1, max_length=160)

    @field_validator("title")
    @classmethod
    def trim_title(cls, value: str) -> str:
        value = reject_nul(value).strip()
        if not value:
            raise ValueError("Title cannot be empty")
        return value


class ConversationRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    title: str
    created_at: datetime
    updated_at: datetime


class MessageRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    role: str
    content: str
    sources: list[dict]
    created_at: datetime


class ChatInput(BaseModel):
    content: str = Field(min_length=1, max_length=20_000)
    document_ids: list[str] = Field(default_factory=list, max_length=12)

    @field_validator("content")
    @classmethod
    def trim_content(cls, value: str) -> str:
        value = reject_nul(value).strip()
        if not value:
            raise ValueError("Message cannot be empty")
        return value

    @field_validator("document_ids")
    @classmethod
    def validate_document_ids(cls, value: list[str]) -> list[str]:
        if len(value) != len(set(value)) or any(not item or len(item) > 36 for item in value):
            raise ValueError("Document attachments are invalid")
        return value


class MemoryCreate(BaseModel):
    content: str = Field(min_length=1, max_length=2000)
    source: str | None = Field(default=None, max_length=160)

    @field_validator("content")
    @classmethod
    def trim_content(cls, value: str) -> str:
        value = reject_nul(value).strip()
        if not value:
            raise ValueError("Memory cannot be empty")
        return value

    @field_validator("source")
    @classmethod
    def trim_source(cls, value: str | None) -> str | None:
        return reject_nul(value).strip() or None if value else None


class MemoryUpdate(BaseModel):
    content: str = Field(min_length=1, max_length=2000)

    @field_validator("content")
    @classmethod
    def trim_content(cls, value: str) -> str:
        value = reject_nul(value).strip()
        if not value:
            raise ValueError("Memory cannot be empty")
        return value


class MemoryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    content: str
    source: str | None
    created_at: datetime
    updated_at: datetime


class DocumentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    filename: str
    created_at: datetime


class DocumentSearchInput(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    limit: int = Field(default=5, ge=1, le=10)

    @field_validator("query")
    @classmethod
    def trim_query(cls, value: str) -> str:
        value = reject_nul(value).strip()
        if not value:
            raise ValueError("Search query cannot be empty")
        return value


class DocumentSearchResult(BaseModel):
    document_id: str
    filename: str
    excerpt: str
    score: float


class SettingsRead(BaseModel):
    model_id: str | None
    response_style: str
    timezone: str
    enabled_tools: list[str]


class SettingsUpdate(BaseModel):
    model_id: str | None = Field(default=None, max_length=160)
    response_style: str = Field(default="clear", pattern="^(clear|concise|detailed)$")
    timezone: str = Field(min_length=1, max_length=80)
    enabled_tools: list[str] = Field(default_factory=list, max_length=10)

    @field_validator("timezone")
    @classmethod
    def trim_timezone(cls, value: str) -> str:
        normalized = reject_nul(value).strip()
        if not normalized:
            raise ValueError("Time zone cannot be empty")
        return normalized

