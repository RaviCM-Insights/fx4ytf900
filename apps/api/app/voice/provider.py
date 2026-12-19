
import asyncio
import logging
import re
from typing import Any

import grpc
import httpx
import riva.client

from app.llm.provider import ProviderError
from app.voice.audio import validate_recording

logger = logging.getLogger(__name__)


class NvidiaSpeechProvider:
    def __init__(
        self,
        api_key: str | None,
        riva_server: str,
        whisper_function_id: str,
        asr_language: str,
        tts_base_url: str,
    ):
        self.api_key = api_key.strip() if api_key else None
        self.riva_server = riva_server.strip()
        self.whisper_function_id = whisper_function_id.strip()
        self.asr_language = asr_language.strip()
        self.tts_base_url = tts_base_url.rstrip("/")

    def _check_configuration(self) -> None:
        if not self.api_key:
            raise ProviderError(
                "provider_not_configured",
                "Add NVIDIA_API_KEY to the API environment.",
            )

        if not self.riva_server or not self.whisper_function_id:
            raise ProviderError(
                "provider_not_configured",
                "NVIDIA Whisper gRPC configuration is missing.",
            )

    def _headers(self) -> dict[str, str]:
        self._check_configuration()

        return {
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "*/*",
        }

    # --------------------------------------------------
    # WHISPER LARGE V3 - NVIDIA RIVA GRPC
    # --------------------------------------------------

    def _transcribe_sync(self, audio: bytes) -> str:
        """
        Synchronous NVIDIA Riva transcription.
        This method is executed using asyncio.to_thread().
        """

        auth = None

        try:
            auth = riva.client.Auth(
                uri=self.riva_server,
                use_ssl=True,
                metadata_args=[
                    ["function-id", self.whisper_function_id],
                    ["authorization", f"Bearer {self.api_key}"],
                ],
            )

            asr_service = riva.client.ASRService(auth)

            recognition_config = riva.client.RecognitionConfig(
                language_code=self.asr_language,
                max_alternatives=1,
                enable_automatic_punctuation=True,
                audio_channel_count=1,
            )

            # Request a future so we can apply a gRPC timeout.
            future = asr_service.offline_recognize(
                audio,
                recognition_config,
                future=True,
            )

            response = future.result(timeout=90)

            if not response.results:
                raise ProviderError(
                    "voice_transcription_empty",
                    "Whisper returned no transcription results.",
                )

            transcripts = []

            for result in response.results:
                if not result.alternatives:
                    continue

                transcript = result.alternatives[0].transcript

                if isinstance(transcript, str) and transcript.strip():
                    transcripts.append(transcript.strip())

            final_transcript = " ".join(transcripts).strip()

            if not final_transcript:
                raise ProviderError(
                    "voice_transcription_empty",
                    "No speech was recognized. Try recording again.",
                )

            return final_transcript

        except grpc.FutureTimeoutError as exc:
            logger.error("NVIDIA Whisper request timed out.")

            raise ProviderError(
                "provider_timeout",
                "NVIDIA Whisper transcription timed out. Retry the recording.",
            ) from exc

        except grpc.RpcError as exc:
            grpc_code = exc.code()
            grpc_details = exc.details() or "No additional details"

            logger.error(
                "NVIDIA Whisper gRPC failure | Code=%s | Details=%s",
                grpc_code,
                grpc_details[:1500],
            )

            if grpc_code in {
                grpc.StatusCode.UNAUTHENTICATED,
                grpc.StatusCode.PERMISSION_DENIED,
            }:
                raise ProviderError(
                    "provider_auth_error",
                    "NVIDIA rejected the configured API key or Function ID.",
                ) from exc

            if grpc_code == grpc.StatusCode.RESOURCE_EXHAUSTED:
                raise ProviderError(
                    "provider_rate_limited",
                    "NVIDIA Whisper rate limit reached. Wait and retry.",
                ) from exc

            if grpc_code == grpc.StatusCode.DEADLINE_EXCEEDED:
                raise ProviderError(
                    "provider_timeout",
                    "NVIDIA Whisper request exceeded its time limit.",
                ) from exc

            if grpc_code == grpc.StatusCode.INVALID_ARGUMENT:
                raise ProviderError(
                    "provider_voice_request",
                    "NVIDIA Whisper rejected the audio or recognition parameters.",
                ) from exc

            if grpc_code == grpc.StatusCode.UNAVAILABLE:
                raise ProviderError(
                    "provider_unavailable",
                    "NVIDIA Whisper service is currently unavailable.",
                ) from exc

            raise ProviderError(
                "provider_unavailable",
                f"NVIDIA Whisper failed: {grpc_code}. Check backend logs.",
            ) from exc

        finally:
            if auth is not None:
                try:
                    auth.channel.close()
                except Exception:
                    logger.warning("Could not close NVIDIA Riva channel.")

    async def transcribe(self, audio: bytes) -> str:
        """
        Validate WAV audio and call NVIDIA Whisper.
        """

        self._check_configuration()

        if not audio:
            raise ProviderError(
                "voice_audio_invalid",
                "No audio data was received.",
            )

        try:
            validate_recording(audio)

        except ValueError as exc:
            raise ProviderError(
                "voice_audio_invalid",
                "Use mono, 16 kHz PCM WAV audio.",
            ) from exc

        try:
            # Riva's Python client is synchronous.
            # Run it in a worker thread to avoid blocking FastAPI.
            return await asyncio.to_thread(
                self._transcribe_sync,
                audio,
            )

        except ProviderError:
            raise

    # --------------------------------------------------
    # MAGPIE TTS - HTTP
    # --------------------------------------------------

    @staticmethod
    def _check_response(response: httpx.Response) -> None:
        if response.is_success:
            return

        request_id = (
            response.headers.get("x-request-id")
            or response.headers.get("request-id")
            or response.headers.get("nvcf-reqid")
            or "not-provided"
        )

        logger.error(
            "NVIDIA TTS failure | Status=%s | Request_ID=%s | Response=%s",
            response.status_code,
            request_id,
            response.text[:1500],
        )

        if response.status_code in {401, 403}:
            raise ProviderError(
                "provider_auth_error",
                "NVIDIA rejected the configured API key.",
            )

        if response.status_code == 429:
            raise ProviderError(
                "provider_rate_limited",
                "NVIDIA TTS rate limit reached. Wait and retry.",
            )

        if response.status_code == 404:
            raise ProviderError(
                "provider_voice_endpoint",
                "NVIDIA TTS endpoint was not found.",
            )

        if response.status_code in {400, 415, 422}:
            raise ProviderError(
                "provider_voice_request",
                "NVIDIA could not process the TTS request.",
            )

        if response.status_code >= 500:
            raise ProviderError(
                "provider_unavailable",
                f"NVIDIA TTS returned HTTP {response.status_code}.",
            )

        raise ProviderError(
            "provider_unavailable",
            f"NVIDIA TTS rejected the request (HTTP {response.status_code}).",
        )

    async def list_voices(self) -> dict[str, list[dict[str, str]]]:
        self._check_configuration()

        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(30.0, connect=15.0)
            ) as client:
                response = await client.get(
                    f"{self.tts_base_url}/list_voices",
                    headers=self._headers(),
                )

            self._check_response(response)
            payload = response.json()

        except httpx.TimeoutException as exc:
            raise ProviderError(
                "provider_timeout",
                "NVIDIA voice-list request timed out.",
            ) from exc

        except httpx.RequestError as exc:
            raise ProviderError(
                "provider_unavailable",
                "NVIDIA voice service could not be reached.",
            ) from exc

        except ValueError as exc:
            raise ProviderError(
                "provider_voice_response",
                "NVIDIA returned an invalid voice list.",
            ) from exc

        if not isinstance(payload, dict):
            raise ProviderError(
                "provider_voice_response",
                "NVIDIA returned an invalid voice list.",
            )

        voices: list[dict[str, str]] = []
        languages: set[str] = set()
        voice_groups: list[tuple[list[str], Any]] = []

        if isinstance(payload.get("voices"), list):
            raw_languages = payload.get("languages", [])

            language_group = (
                [item for item in raw_languages if isinstance(item, str)]
                if isinstance(raw_languages, list)
                else []
            )

            voice_groups.append(
                (language_group, payload["voices"])
            )

        else:
            for locale_group, detail in payload.items():
                if (
                    isinstance(detail, dict)
                    and isinstance(detail.get("voices"), list)
                ):
                    locales = [
                        item.strip()
                        for item in locale_group.split(",")
                        if item.strip()
                    ]

                    voice_groups.append(
                        (locales, detail["voices"])
                    )

                elif isinstance(locale_group, str) and isinstance(detail, list):
                    voice_groups.append(
                        ([locale_group.strip()], detail)
                    )

        for locales, raw_voices in voice_groups:
            for voice_id in raw_voices:
                if (
                    not isinstance(voice_id, str)
                    or not voice_id.startswith("Magpie-Multilingual.")
                ):
                    continue

                parts = voice_id.split(".")

                if len(parts) < 3:
                    continue

                locale = next(
                    (
                        item
                        for item in locales
                        if item.casefold() == parts[1].casefold()
                    ),
                    parts[1],
                )

                if not re.fullmatch(
                    r"[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})+",
                    locale,
                ):
                    continue

                languages.add(locale)

                voices.append(
                    {
                        "id": voice_id,
                        "language": locale,
                        "label": ".".join(parts[2:]),
                    }
                )

        if not voices:
            raise ProviderError(
                "provider_voice_response",
                "NVIDIA did not return usable voice options.",
            )

        return {
            "languages": sorted(languages),
            "voices": voices,
        }

    async def synthesize(
        self,
        text: str,
        language: str,
        voice: str | None,
    ) -> bytes:

        if not isinstance(text, str) or not text.strip() or len(text) > 2000:
            raise ProviderError(
                "voice_text_invalid",
                "Speech text must contain between 1 and 2,000 characters.",
            )

        if not isinstance(language, str) or not language.strip():
            raise ProviderError(
                "voice_language_invalid",
                "Select a valid speech language.",
            )

        if voice is not None and not re.fullmatch(
            r"Magpie-Multilingual\.[A-Za-z]{2,3}-[A-Za-z0-9]{2,8}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?",
            voice,
        ):
            raise ProviderError(
                "voice_id_invalid",
                "Choose a voice from the available NVIDIA voices.",
            )

        if (
            voice is not None
            and voice.split(".")[1].casefold() != language.casefold()
        ):
            raise ProviderError(
                "voice_id_invalid",
                "Choose a voice that matches the selected language.",
            )

        form = {
            "text": text.strip(),
            "language": language.strip(),
            "encoding": "LINEAR_PCM",
            "sample_rate_hz": "44100",
        }

        if voice:
            form["voice"] = voice

        # NVIDIA TTS expects multipart/form-data.
        multipart_form = {
            key: (None, value)
            for key, value in form.items()
        }

        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(90.0, connect=15.0)
            ) as client:
                response = await client.post(
                    f"{self.tts_base_url}/synthesize",
                    headers=self._headers(),
                    files=multipart_form,
                )

            self._check_response(response)

            audio = response.content

            if (
                len(audio) < 44
                or not audio.startswith(b"RIFF")
                or audio[8:12] != b"WAVE"
            ):
                raise ProviderError(
                    "provider_voice_response",
                    "NVIDIA returned an invalid WAV audio file.",
                )

            return audio

        except httpx.TimeoutException as exc:
            raise ProviderError(
                "provider_timeout",
                "NVIDIA speech synthesis timed out.",
            ) from exc

        except httpx.RequestError as exc:
            raise ProviderError(
                "provider_unavailable",
                "NVIDIA speech synthesis could not be reached.",
            ) from exc
