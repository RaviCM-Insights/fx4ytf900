from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field, field_validator

from app.core.dependencies import CurrentUser
from app.schemas import reject_nul
from app.services.image_generation import ImageGenerationError, generate_nvidia_image

router = APIRouter(prefix="/tools/image-generation", tags=["tools"])


class ImageGenerationInput(BaseModel):
    prompt: str = Field(min_length=1, max_length=10_000)

    @field_validator("prompt")
    @classmethod
    def validate_prompt(cls, value: str) -> str:
        value = reject_nul(value).strip()
        if not value:
            raise ValueError("Describe the image you want to generate.")
        return value


@router.post("")
async def generate_image(payload: ImageGenerationInput, _user: CurrentUser) -> Response:
    try:
        image_bytes, mime_type = await generate_nvidia_image(payload.prompt)
    except ImageGenerationError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "message": exc.message},
        ) from exc

    extension = "png" if mime_type == "image/png" else "webp" if mime_type == "image/webp" else "jpg"
    return Response(
        content=image_bytes,
        media_type=mime_type,
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f'inline; filename="generated-image.{extension}"',
            "X-Content-Type-Options": "nosniff",
        },
    )
