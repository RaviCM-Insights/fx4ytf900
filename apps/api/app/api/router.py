from fastapi import APIRouter

from app.api import (
    account,
    auth,
    call_sessions,
    chat,
    conversations,
    document_generation,
    documents,
    image_generation,
    memories,
    password_reset,
    settings,
    tools,
    voice,
)

api_router = APIRouter()
api_router.include_router(auth.router)
api_router.include_router(chat.router)
api_router.include_router(call_sessions.router)
api_router.include_router(password_reset.router)
api_router.include_router(account.router)
api_router.include_router(conversations.router)
api_router.include_router(memories.router)
api_router.include_router(documents.router)
api_router.include_router(document_generation.router)
api_router.include_router(settings.router)
api_router.include_router(image_generation.router)
api_router.include_router(tools.router)
api_router.include_router(voice.router)

