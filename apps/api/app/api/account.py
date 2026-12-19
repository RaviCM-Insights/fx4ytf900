from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import delete, select

from app.api.auth import CSRF_COOKIE, SESSION_COOKIE
from app.api.call_sessions import CallDetail
from app.core.config import settings
from app.core.dependencies import CurrentUser, Database
from app.core.security import verify_password
from app.db.models import AuditLog, CallSession, Conversation, Document, Memory, Message
from app.schemas import DeleteAccountInput

router = APIRouter(prefix="/account", tags=["account"])


@router.get("/export")
def export_account(user: CurrentUser, db: Database) -> dict:
    conversations = db.scalars(select(Conversation).where(Conversation.user_id == user.id)).all()
    messages = []
    for conversation in conversations:
        for row in db.scalars(select(Message).where(Message.conversation_id == conversation.id)).all():
            messages.append({"conversation_id": conversation.id, "role": row.role, "content": row.content, "sources": row.sources, "created_at": row.created_at.isoformat()})
    memories = db.scalars(select(Memory).where(Memory.user_id == user.id)).all()
    documents = db.scalars(select(Document).where(Document.user_id == user.id)).all()
    return {
        "user": {"id": user.id, "email": user.email, "created_at": user.created_at.isoformat()},
        "preferences": user.preferences,
        "conversations": [{"id": row.id, "title": row.title, "created_at": row.created_at.isoformat()} for row in conversations],
        "messages": messages,
        "call_sessions": [CallDetail.model_validate(row).model_dump(mode="json") for row in
                          db.scalars(select(CallSession).where(CallSession.user_id == user.id))],
        "memories": [{"id": row.id, "content": row.content, "source": row.source, "created_at": row.created_at.isoformat()} for row in memories],
        "documents": [{"id": row.id, "filename": row.filename, "content": row.content, "created_at": row.created_at.isoformat()} for row in documents],
    }


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(payload: DeleteAccountInput, user: CurrentUser, db: Database, response: Response) -> Response:
    if not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Password confirmation failed")
    db.execute(delete(AuditLog).where(AuditLog.user_id == user.id))
    db.delete(user)
    db.commit()
    response.delete_cookie(SESSION_COOKIE, path="/", secure=settings.auth_cookie_secure, httponly=True, samesite=settings.auth_cookie_samesite)
    response.delete_cookie(CSRF_COOKIE, path="/", secure=settings.auth_cookie_secure, httponly=False, samesite=settings.auth_cookie_samesite)
    response.headers["Clear-Site-Data"] = '"cache", "cookies", "storage"'
    response.status_code = status.HTTP_204_NO_CONTENT
    return response

