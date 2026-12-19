import base64
import binascii
import io

import httpx
from PIL import Image

from app.core.config import settings
from app.services.llm_client import create_tls_context

NVIDIA_IMAGE_ENDPOINT = "https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-dev"
MAX_IMAGE_BYTES = 20 * 1024 * 1024


class ImageGenerationError(Exception):
    def __init__(self, code: str, message: str, status_code: int):
        self.code = code
        self.message = message
        self.status_code = status_code
        super().__init__(message)


async def generate_nvidia_image(prompt: str) -> tuple[bytes, str]:
    api_keys = settings.all_nvidia_api_keys
    if not api_keys:
        raise ImageGenerationError(
            "provider_not_configured",
            "Set NVIDIA_API_KEY or NVIDIA_API_KEYS in the API environment to enable image generation.",
            503,
        )

    timeout = httpx.Timeout(180.0, connect=10.0)
    last_auth_error = False

    try:
        async with httpx.AsyncClient(verify=create_tls_context(), timeout=timeout) as client:
            for key_index, api_key in enumerate(api_keys):
                response = await client.post(
                    NVIDIA_IMAGE_ENDPOINT,
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Accept": "application/json",
                        "Content-Type": "application/json",
                    },
                    json={
                        "prompt": prompt,
                        "height": 1024,
                        "width": 1024,
                        "steps": 50,
                        "samples": 1,
                    },
                )

                if response.status_code in {401, 403}:
                    last_auth_error = True
                    if key_index < len(api_keys) - 1:
                        continue
                    raise ImageGenerationError(
                        "provider_auth_error",
                        "NVIDIA rejected the configured API key. Check that it has access to FLUX image generation.",
                        502,
                    )

                if response.status_code == 429:
                    if key_index < len(api_keys) - 1:
                        continue
                    raise ImageGenerationError(
                        "provider_rate_limited",
                        "NVIDIA image generation is rate limited. Wait a moment and try again.",
                        429,
                    )

                if response.status_code in {400, 422}:
                    raise ImageGenerationError(
                        "invalid_image_request",
                        "NVIDIA could not accept this image request. Try a different prompt.",
                        422,
                    )

                if not response.is_success:
                    raise ImageGenerationError(
                        "provider_error",
                        "NVIDIA image generation failed. Retry shortly.",
                        502,
                    )

                try:
                    body = response.json()
                    image_data = body["data"][0]["b64_json"]
                    if not isinstance(image_data, str) or len(image_data) > (MAX_IMAGE_BYTES * 4 // 3 + 8):
                        raise ValueError("Invalid image payload size")
                    image_bytes = base64.b64decode(image_data, validate=True)
                except (ValueError, KeyError, IndexError, TypeError, binascii.Error) as exc:
                    raise ImageGenerationError(
                        "invalid_provider_response",
                        "NVIDIA returned an invalid image response. Retry the request.",
                        502,
                    ) from exc

                if not image_bytes or len(image_bytes) > MAX_IMAGE_BYTES:
                    raise ImageGenerationError(
                        "invalid_provider_response",
                        "NVIDIA returned an image with an unsupported size.",
                        502,
                    )

                try:
                    with Image.open(io.BytesIO(image_bytes)) as image:
                        if image.width * image.height > 20_000_000:
                            raise ValueError("Image dimensions are too large")
                        mime_type = Image.MIME.get(image.format or "")
                        image.verify()
                except Exception as exc:
                    raise ImageGenerationError(
                        "invalid_provider_response",
                        "NVIDIA returned an invalid image. Retry the request.",
                        502,
                    ) from exc

                if mime_type not in {"image/jpeg", "image/png", "image/webp"}:
                    raise ImageGenerationError(
                        "invalid_provider_response",
                        "NVIDIA returned an unsupported image format.",
                        502,
                    )
                return image_bytes, mime_type

    except httpx.TimeoutException as exc:
        raise ImageGenerationError(
            "provider_timeout",
            "Image generation took too long. Retry with a shorter prompt.",
            504,
        ) from exc
    except httpx.RequestError as exc:
        raise ImageGenerationError(
            "provider_unavailable",
            "Cannot connect to NVIDIA image generation. Check the API server connection and retry.",
            503,
        ) from exc

    if last_auth_error:
        raise ImageGenerationError(
            "provider_auth_error",
            "NVIDIA rejected the configured API keys.",
            502,
        )
    raise ImageGenerationError("provider_unavailable", "NVIDIA image generation is unavailable.", 503)
