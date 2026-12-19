import csv
import io
import os
import re
import shutil
from datetime import datetime
from pathlib import Path, PurePath
from typing import Annotated

import pytesseract
from docx import Document as WordDocument
from docx.shared import Inches, Pt, RGBColor
from fastapi import APIRouter, File, HTTPException, UploadFile, status
from fastapi.responses import StreamingResponse
from openpyxl import load_workbook
from PIL import Image, UnidentifiedImageError
from pptx import Presentation
from pydantic import BaseModel, Field
from pypdf import PdfReader
from sqlalchemy import LargeBinary, cast, func, select

from app.core.config import settings
from app.core.dependencies import CurrentUser, Database
from app.db.models import Document, DocumentChunk
from app.knowledge.service import add_document, chunk_text, search_documents
from app.schemas import DocumentRead, DocumentSearchInput, DocumentSearchResult

router = APIRouter(prefix="/documents", tags=["knowledge base"])
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".bmp"}
IMAGE_MIME_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".tif": "image/tiff", ".tiff": "image/tiff", ".bmp": "image/bmp"}
ALLOWED_SUFFIXES = {".txt", ".md", ".csv", ".pdf", ".docx", ".xlsx", ".pptx", *IMAGE_SUFFIXES}


class DocumentExportInput(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    content: str = Field(min_length=1, max_length=30_000)


@router.post("/export/docx")
def export_analysis_docx(payload: DocumentExportInput, user: CurrentUser) -> StreamingResponse:
    if not payload.title.strip() or len(payload.title) > 160 or not payload.content.strip() or len(payload.content) > 30_000:
        raise HTTPException(status_code=422, detail="Provide a title and analysis under 30,000 characters.")
    document = WordDocument()
    section = document.sections[0]
    section.top_margin = Inches(0.72)
    section.bottom_margin = Inches(0.72)
    section.left_margin = Inches(0.82)
    section.right_margin = Inches(0.82)
    normal = document.styles["Normal"]
    normal.font.name = "Aptos"
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = RGBColor(40, 48, 62)
    for style_name, size in (("Title", 25), ("Heading 1", 17), ("Heading 2", 13)):
        style = document.styles[style_name]
        style.font.name = "Aptos Display"
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor(72, 81, 190)
    document.add_heading(payload.title.strip(), 0)
    subtitle = document.add_paragraph("Image and document analysis")
    subtitle.runs[0].font.color.rgb = RGBColor(110, 119, 138)
    document.add_paragraph(datetime.now().strftime("Prepared %B %d, %Y"))
    document.add_paragraph()
    for line in payload.content.splitlines():
        text = line.strip()
        if not text:
            continue
        if text.startswith("### "):
            document.add_heading(text[4:], level=2)
        elif text.startswith("## "):
            document.add_heading(text[3:], level=1)
        elif text.startswith("# "):
            document.add_heading(text[2:], level=1)
        elif text.startswith(("- ", "* ", "• ")):
            document.add_paragraph(text[2:], style="List Bullet")
        elif len(text) > 2 and text[0].isdigit() and text[1:3] in {". ", ") "}:
            document.add_paragraph(text[3:], style="List Number")
        else:
            document.add_paragraph(text)
    output = io.BytesIO()
    document.save(output)
    output.seek(0)
    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": 'attachment; filename="assistant-analysis.docx"'},
    )


@router.post("/{document_id}/convert/docx")
def convert_uploaded_document_docx(document_id: str, user: CurrentUser, db: Database) -> StreamingResponse:
    source = owned_document(db, user.id, document_id)
    if not source.content.strip() and not source.image_data:
        raise HTTPException(status_code=422, detail="This upload has no readable content to convert.")

    converted = WordDocument()
    section = converted.sections[0]
    section.top_margin = Inches(0.72)
    section.bottom_margin = Inches(0.72)
    section.left_margin = Inches(0.82)
    section.right_margin = Inches(0.82)
    normal = converted.styles["Normal"]
    normal.font.name = "Aptos"
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = RGBColor(40, 48, 62)
    title_style = converted.styles["Title"]
    title_style.font.name = "Aptos Display"
    title_style.font.size = Pt(24)
    title_style.font.color.rgb = RGBColor(72, 81, 190)

    title = Path(source.filename).stem.strip() or "Converted document"
    converted.add_heading(title, level=0)
    metadata = converted.add_paragraph(f"Converted from {source.filename}")
    metadata.runs[0].font.color.rgb = RGBColor(110, 119, 138)
    converted.add_paragraph(datetime.now().strftime("Prepared %B %d, %Y"))
    converted.add_paragraph()

    for line in source.content.splitlines():
        text = line.strip()
        if not text:
            continue
        if text.startswith("### "):
            converted.add_heading(text[4:], level=2)
        elif text.startswith(("## ", "# ")):
            converted.add_heading(text[3:] if text.startswith("## ") else text[2:], level=1)
        elif text.startswith(("- ", "* ", "• ")):
            converted.add_paragraph(text[2:], style="List Bullet")
        elif len(text) > 2 and text[0].isdigit() and text[1:3] in {". ", ") "}:
            converted.add_paragraph(text[3:], style="List Number")
        else:
            converted.add_paragraph(text)

    if source.image_data and source.image_mime_type in {"image/png", "image/jpeg"}:
        converted.add_page_break()
        converted.add_heading("Original image", level=1)
        converted.add_picture(io.BytesIO(source.image_data), width=Inches(6.2))

    output = io.BytesIO()
    converted.save(output)
    output.seek(0)
    filename = re.sub(r"[^A-Za-z0-9_-]+", "-", title).strip("-") or "converted-document"
    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="{filename}.docx"'},
    )


def configure_tesseract() -> None:
    """Find a standard Windows Tesseract install even when it is not on PATH."""
    configured_command = pytesseract.pytesseract.tesseract_cmd
    if shutil.which(configured_command):
        return

    candidates = [
        Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Tesseract-OCR" / "tesseract.exe",
        Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "Tesseract-OCR" / "tesseract.exe",
        Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Tesseract-OCR" / "tesseract.exe",
    ]
    for candidate in candidates:
        if candidate.is_file():
            pytesseract.pytesseract.tesseract_cmd = str(candidate)
            return


def extract_text(filename: str, raw: bytes) -> str:
    suffix = PurePath(filename).suffix.lower()
    if suffix in {".txt", ".md", ".csv"}:
        text = raw.decode("utf-8-sig")
        if suffix == ".csv":
            text = "\n".join(" | ".join(row) for row in csv.reader(io.StringIO(text)))
        return text
    if suffix == ".pdf":
        return "\n".join(page.extract_text() or "" for page in PdfReader(io.BytesIO(raw)).pages)
    if suffix == ".docx":
        doc = WordDocument(io.BytesIO(raw))
        return "\n".join([p.text for p in doc.paragraphs] + [" | ".join(c.text for c in row.cells) for table in doc.tables for row in table.rows])
    if suffix == ".xlsx":
        workbook = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
        try:
            return "\n".join(" | ".join(str(value) if value is not None else "" for value in row) for sheet in workbook.worksheets for row in sheet.iter_rows(values_only=True))
        finally:
            workbook.close()
    if suffix == ".pptx":
        presentation = Presentation(io.BytesIO(raw))
        return "\n".join(shape.text for slide in presentation.slides for shape in slide.shapes if getattr(shape, "has_text_frame", False))
    if suffix in IMAGE_SUFFIXES:
        try:
            with Image.open(io.BytesIO(raw)) as image:
                image.verify()
            with Image.open(io.BytesIO(raw)) as image:
                if image.width * image.height > 40_000_000:
                    raise ValueError("Image dimensions exceed the OCR limit")
                configure_tesseract()
                return pytesseract.image_to_string(image, timeout=30).strip()
        except pytesseract.TesseractNotFoundError:
            # Keep the image available for vision-model analysis even if local OCR is absent.
            return ""
        except pytesseract.TesseractError as exc:
            raise ValueError("Image text extraction failed") from exc
        except UnidentifiedImageError as exc:
            raise ValueError("Invalid image file") from exc
    raise HTTPException(status_code=415, detail="Unsupported file type")


def owned_document(db, user_id: str, document_id: str) -> Document:
    document = db.scalar(select(Document).where(Document.id == document_id, Document.user_id == user_id))
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    return document


@router.get("", response_model=list[DocumentRead])
def list_documents(user: CurrentUser, db: Database) -> list[Document]:
    return list(db.scalars(select(Document).where(Document.user_id == user.id).order_by(Document.created_at.desc())).all())


@router.post("", response_model=DocumentRead, status_code=status.HTTP_201_CREATED)
async def upload_document(user: CurrentUser, db: Database, file: Annotated[UploadFile, File()]) -> Document:
    original_name = (file.filename or "").replace("\\", "/").split("/")[-1].strip()
    suffix = "." + original_name.rsplit(".", 1)[-1].lower() if "." in original_name else ""
    if not original_name or "\x00" in original_name or suffix not in ALLOWED_SUFFIXES:
        raise HTTPException(status_code=415, detail="Supported formats: TXT, Markdown, CSV, PDF, DOCX, XLSX, PPTX, PNG, JPG, WEBP, TIFF, BMP")
    raw = await file.read(settings.max_upload_bytes + 1)
    if len(raw) > settings.max_upload_bytes:
        raise HTTPException(status_code=413, detail=f"File exceeds the {settings.max_upload_bytes}-byte upload limit")
    try:
        content = extract_text(original_name, raw)
    except (UnicodeDecodeError, ValueError, OSError) as exc:
        raise HTTPException(status_code=415, detail="File is invalid, password-protected, or cannot be read") from exc
    image_mime_type = IMAGE_MIME_TYPES.get(suffix)
    if not content.strip() and image_mime_type is None:
        raise HTTPException(status_code=422, detail="File is empty")
    if "\x00" in content:
        raise HTTPException(status_code=415, detail="Text files cannot contain NUL characters")
    document_count, stored_bytes = db.execute(
        select(
            func.count(Document.id),
            func.coalesce(
                func.sum(
                    func.length(cast(Document.content, LargeBinary))
                    + func.coalesce(func.length(Document.image_data), 0)
                ),
                0,
            ),
        ).where(Document.user_id == user.id)
    ).one()
    if document_count >= settings.max_document_count:
        raise HTTPException(status_code=429, detail="Document storage limit reached. Delete an older document first.")
    if stored_bytes + len(raw) > settings.max_document_storage_bytes:
        raise HTTPException(status_code=429, detail="Account document storage limit reached. Delete an older document first.")
    return add_document(
        db,
        user.id,
        original_name[:255],
        content,
        image_data=raw if image_mime_type else None,
        image_mime_type=image_mime_type,
    )


@router.post("/search", response_model=list[DocumentSearchResult])
def search(payload: DocumentSearchInput, user: CurrentUser, db: Database) -> list[dict]:
    return search_documents(db, user.id, payload.query, payload.limit)


@router.post("/{document_id}/reindex", response_model=DocumentRead)
def reindex_document(document_id: str, user: CurrentUser, db: Database) -> Document:
    document = owned_document(db, user.id, document_id)
    db.query(DocumentChunk).filter(DocumentChunk.document_id == document.id).delete(synchronize_session=False)
    for index, content in enumerate(chunk_text(document.content)):
        db.add(DocumentChunk(document_id=document.id, chunk_index=index, content=content))
    db.commit()
    db.refresh(document)
    return document


@router.delete("/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_document(document_id: str, user: CurrentUser, db: Database) -> None:
    db.delete(owned_document(db, user.id, document_id))
    db.commit()

