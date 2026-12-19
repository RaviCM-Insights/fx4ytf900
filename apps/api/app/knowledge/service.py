import hashlib
import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Document, DocumentChunk
from app.memory.service import rank_text

CHUNK_SIZE = 1200
CHUNK_OVERLAP = 120


def chunk_text(content: str) -> list[str]:
    normalized = content.strip()
    if not normalized:
        return []
    chunks: list[str] = []
    start = 0
    while start < len(normalized):
        end = min(start + CHUNK_SIZE, len(normalized))
        if end < len(normalized):
            boundary = normalized.rfind("\n", start + CHUNK_SIZE // 2, end)
            if boundary < 0:
                boundary = normalized.rfind(" ", start + CHUNK_SIZE // 2, end)
            if boundary > start:
                end = boundary
        part = normalized[start:end].strip()
        if part:
            chunks.append(part)
        if end >= len(normalized):
            break
        start = max(end - CHUNK_OVERLAP, start + 1)
    return chunks


def add_document(
    db: Session,
    user_id: str,
    filename: str,
    content: str,
    image_data: bytes | None = None,
    image_mime_type: str | None = None,
) -> Document:
    document = Document(
        user_id=user_id,
        filename=filename,
        content=content,
        content_hash=hashlib.sha256(content.encode("utf-8")).hexdigest(),
        image_data=image_data,
        image_mime_type=image_mime_type,
    )
    db.add(document)
    db.flush()
    for index, chunk in enumerate(chunk_text(content)):
        db.add(DocumentChunk(document_id=document.id, chunk_index=index, content=chunk))
    db.commit()
    db.refresh(document)
    return document


def search_documents(db: Session, user_id: str, query: str, limit: int = 5) -> list[dict]:
    rows = db.execute(
        select(DocumentChunk, Document)
        .join(Document, Document.id == DocumentChunk.document_id)
        .where(Document.user_id == user_id)
    ).all()
    ranked = [
        (
            (1_000_000 if document.filename.casefold() in query.casefold() else 0)
            + rank_text(query, chunk.content),
            chunk.chunk_index,
            document.filename,
            document.id,
            chunk.content,
        )
        for chunk, document in rows
    ]
    ranked = [item for item in ranked if item[0] > 0]
    ranked.sort(key=lambda item: (item[0], -item[1]), reverse=True)
    results = []
    seen: set[tuple[str, int]] = set()
    for score, chunk_index, filename, document_id, content in ranked:
        key = (document_id, chunk_index)
        if key in seen:
            continue
        seen.add(key)
        excerpt = re.sub(r"\s+", " ", content).strip()
        results.append({"document_id": document_id, "filename": filename, "excerpt": excerpt, "score": round(score, 3)})
        if len(results) >= limit:
            break
    return results


def retrieve_document_context(db: Session, user_id: str, query: str, limit: int = 4) -> list[dict]:
    return search_documents(db, user_id, query, limit)

