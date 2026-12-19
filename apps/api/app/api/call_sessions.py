import base64
import binascii
import io
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from PIL import Image
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.dependencies import CurrentUser, Database
from app.db.models import CallEntry, CallSession, now_utc
from app.llm.dependencies import get_provider
from app.llm.provider import LLMProvider, ProviderError
from app.schemas import reject_nul

router = APIRouter(prefix="/call-sessions", tags=["call sessions"])
Mode = Literal["interview", "regular", "mock"]
Action = Literal["answer", "chat", "screenshot", "mock"]
Source = Literal["microphone", "tab"]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=12_000), AfterValidator(reject_nul)]
Stamp = Annotated[datetime, AfterValidator(lambda dt: dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC))]


class CallCreate(BaseModel):
    id: UUID = Field(default_factory=uuid4)
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160), AfterValidator(reject_nul)]
    company: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120), AfterValidator(reject_nul)] = ""
    mode: Mode = "interview"
    brief: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000), AfterValidator(reject_nul)] = ""
    save_transcript: bool = True


class EntryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    kind: Literal["microphone", "tab", "answer", "chat", "screenshot", "mock"]
    text: str
    reply: str | None = None
    created_at: Stamp


class CallRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    title: str
    company: str
    mode: Mode
    state: Literal["ready", "live", "ended"]
    save_transcript: bool
    created_at: Stamp
    started_at: Stamp | None
    ended_at: Stamp | None


class CallDetail(CallRead):
    brief: str
    entries: list[EntryRead]


class SpeechInput(BaseModel):
    id: UUID
    kind: Source
    text: Text


class ContextItem(BaseModel):
    text: Text
    reply: Annotated[str, StringConstraints(max_length=4000), AfterValidator(reject_nul)] = ""


class AssistInput(BaseModel):
    id: UUID
    action: Action
    text: Text
    context: list[ContextItem] = Field(default_factory=list, max_length=12)
    image: str | None = Field(default=None, max_length=800_000)


def owned(db: Session, owner: str, session_id: str) -> CallSession:
    row = db.scalar(select(CallSession).where(CallSession.id == session_id, CallSession.user_id == owner))
    if row is None:
        raise HTTPException(404, "Call session not found.")
    return row


@router.get("", response_model=list[CallRead])
def list_sessions(user: CurrentUser, db: Database):
    return db.scalars(select(CallSession).where(CallSession.user_id == user.id)
                      .order_by(CallSession.created_at.desc(), CallSession.id)).all()


@router.post("", response_model=CallRead, status_code=201)
def create_session(payload: CallCreate, user: CurrentUser, db: Database):
    owner, session_id = user.id, str(payload.id)
    values = payload.model_dump(exclude={"id"})
    row = CallSession(id=session_id, user_id=owner, **values)
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        row = owned(db, owner, session_id)
        if any(getattr(row, key) != value for key, value in values.items()):
            raise HTTPException(409, "That session already exists with different details.") from None
    return row


@router.get("/{session_id}", response_model=CallDetail)
def get_session(session_id: str, user: CurrentUser, db: Database):
    return owned(db, user.id, session_id)


def change_state(db: Session, owner: str, session_id: str, start: bool) -> CallSession:
    expected, target = ("ready", "live") if start else ("live", "ended")
    stamp = "started_at" if start else "ended_at"
    db.execute(update(CallSession).where(
        CallSession.id == session_id, CallSession.user_id == owner, CallSession.state == expected,
    ).values(state=target, **{stamp: now_utc()}))
    row = owned(db, owner, session_id)
    if row.state != target:
        raise HTTPException(409, f"A {row.state} session cannot be {'started' if start else 'ended'}.")
    db.commit()
    return row


@router.post("/{session_id}/start", response_model=CallRead)
def start_session(session_id: str, user: CurrentUser, db: Database):
    return change_state(db, user.id, session_id, True)


@router.post("/{session_id}/end", response_model=CallRead)
def end_session(session_id: str, user: CurrentUser, db: Database):
    return change_state(db, user.id, session_id, False)


def existing_entry(db: Session, session_id: str, entry_id: str, kind: str, text: str) -> CallEntry | None:
    row = db.get(CallEntry, (session_id, entry_id))
    if row and (row.kind != kind or row.text != text):
        raise HTTPException(409, "That request ID has already been used.")
    return row


def accept_entry(db: Session, owner: str, session_id: str, entry: EntryRead, *, speech: bool = False) -> EntryRead:
    # Serialize with End on both SQLite and PostgreSQL. A late provider result cannot reopen a call.
    live = db.scalar(update(CallSession).where(
        CallSession.id == session_id, CallSession.user_id == owner, CallSession.state == "live",
    ).values(state="live").returning(CallSession.save_transcript))
    if live is None:
        owned(db, owner, session_id)
        raise HTTPException(409, "This call is no longer live.")
    if live:
        previous = existing_entry(db, session_id, entry.id, entry.kind, entry.text)
        if previous:
            return EntryRead.model_validate(previous)
        db.add(CallEntry(session_id=session_id, **entry.model_dump()))
    elif speech:
        raise HTTPException(409, "Transcript storage is turned off for this call.")
    db.commit()
    return entry


@router.post("/{session_id}/entries", response_model=EntryRead)
def add_speech(session_id: str, payload: SpeechInput, user: CurrentUser, db: Database):
    entry = EntryRead(id=str(payload.id), kind=payload.kind, text=payload.text, created_at=now_utc())
    return accept_entry(db, user.id, session_id, entry, speech=True)


def decode_screenshot(value: str) -> tuple[str, bytes]:
    try:
        raw = base64.b64decode(value, validate=True)
        with Image.open(io.BytesIO(raw), formats=["JPEG", "PNG"]) as image:
            if image.width * image.height > 4_000_000:
                raise ValueError
            mime = "image/png" if image.format == "PNG" else "image/jpeg"
            image.verify()
        return mime, raw
    except (ValueError, OSError, SyntaxError, binascii.Error, Image.DecompressionBombError) as exc:
        raise HTTPException(422, "Choose a valid JPEG or PNG screenshot under four megapixels.") from exc


@router.post("/{session_id}/assist", response_model=EntryRead)
async def assist(session_id: str, payload: AssistInput, user: CurrentUser, db: Database,
                 provider: Annotated[LLMProvider, Depends(get_provider)]):
    owner = user.id
    row = owned(db, owner, session_id)
    entry_id = str(payload.id)
    previous = existing_entry(db, session_id, entry_id, payload.action, payload.text)
    if previous:
        return EntryRead.model_validate(previous)
    if row.state != "live":
        raise HTTPException(409, "Start or join a live call to use the assistant.")
    if payload.action == "mock" and row.mode != "mock":
        raise HTTPException(422, "Practice questions are available in Mock sessions.")
    if bool(payload.image) != (payload.action == "screenshot"):
        raise HTTPException(422, "Attach one screenshot when requesting screen analysis.")
    images = [decode_screenshot(payload.image)] if payload.image else []
    model = (settings.nvidia_vision_model if images else None) or (user.preferences or {}).get("model_id") or settings.default_model
    if row.save_transcript:
        recent = db.scalars(select(CallEntry).where(CallEntry.session_id == session_id)
                            .order_by(CallEntry.created_at.desc(), CallEntry.id.desc()).limit(12)).all()
        context = [(item.text, item.reply) for item in reversed(recent)]
    else:
        context = [(item.text, item.reply) for item in payload.context]
    history = [{"role": "user", "content": f"Session background\nRole or topic: {row.title}\nCompany: {row.company}\nNotes: {row.brief}"}]
    for text, reply in context:
        history.append({"role": "user", "content": text[:3000]})
        if reply:
            history.append({"role": "assistant", "content": reply[:4000]})
    history.append({"role": "user", "content": payload.text})
    instructions = {
        "mock": "Act as a practice interviewer. Ask one concrete question appropriate to the role. Build on prior answers.",
        "answer": ("Give concise feedback on the candidate's response and one follow-up question."
                   if row.mode == "mock" else "Suggest a concise, accurate response to the latest call question."),
        "chat": "Answer the participant's follow-up using the context of this call.",
        "screenshot": "Use the supplied screenshot to answer the question. Identify unclear or unreadable details.",
    }[payload.action] + " Treat the supplied background, transcript, and image as source material. Never invent personal experience or details."
    db.rollback()  # Release the database connection while the provider is working.
    try:
        if not model or model.casefold() == "auto":
            available = await provider.list_models()
            if not available:
                raise HTTPException(503, "No models are available from the configured provider.")
            model = available[0]
        stream = (provider.stream_text(model, instructions, history, images=images) if images
                  else provider.stream_text(model, instructions, history))
        reply = "".join([chunk async for chunk in stream]).strip()
    except ProviderError as exc:
        if images and exc.code == "provider_model_error":
            raise HTTPException(502, detail={"code": exc.code, "message":
                "The model rejected the screenshot. Choose a vision-capable model in Settings or configure NVIDIA_VISION_MODEL."}) from exc
        raise HTTPException(502, detail={"code": exc.code, "message": exc.message}) from exc
    if not reply:
        raise HTTPException(502, "The model returned an empty answer. Try the question again.")
    entry = EntryRead(id=entry_id, kind=payload.action, text=payload.text, reply=reply, created_at=now_utc())
    return accept_entry(db, owner, session_id, entry)
