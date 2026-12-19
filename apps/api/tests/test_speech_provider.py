import io
import wave

import httpx
import pytest

from app.llm.provider import ProviderError
from app.voice.provider import NvidiaSpeechProvider


def wav_recording(rate: int = 16_000, seconds: int = 1) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as recording:
        recording.setnchannels(1)
        recording.setsampwidth(2)
        recording.setframerate(rate)
        recording.writeframes(b"\0\0" * rate * seconds)
    return buffer.getvalue()


def patch_transport(monkeypatch: pytest.MonkeyPatch, handler) -> None:
    original_client = httpx.AsyncClient
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        "app.voice.provider.httpx.AsyncClient",
        lambda **kwargs: original_client(transport=transport, **kwargs),
    )


@pytest.mark.asyncio
async def test_multilingual_transcription_sends_wav_to_configured_nvidia_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    audio = wav_recording()
    provider = NvidiaSpeechProvider("test-key", "grpc.example:443", "test-function", "multi", "https://tts.example/v1/audio")
    captured: list[bytes] = []

    def transcribe_sync(received_audio: bytes) -> str:
        captured.append(received_audio)
        return "Hello from a multilingual recording."

    monkeypatch.setattr(provider, "_transcribe_sync", transcribe_sync)
    assert await provider.transcribe(audio) == "Hello from a multilingual recording."
    assert captured == [audio]


@pytest.mark.asyncio
async def test_voice_discovery_normalizes_supported_locales(monkeypatch: pytest.MonkeyPatch) -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://tts.example/v1/audio/list_voices"
        return httpx.Response(200, json={
            "en-US,hi-IN": {
                "voices": [
                    "Magpie-Multilingual.EN-US.Aria",
                    "Magpie-Multilingual.HI-IN.Kavya",
                ],
            },
        })

    patch_transport(monkeypatch, handler)
    provider = NvidiaSpeechProvider("test-key", "grpc.example:443", "test-function", "multi", "https://tts.example/v1/audio")
    options = await provider.list_voices()
    assert options["languages"] == ["en-US", "hi-IN"]
    assert options["voices"] == [
        {"id": "Magpie-Multilingual.EN-US.Aria", "language": "en-US", "label": "Aria"},
        {"id": "Magpie-Multilingual.HI-IN.Kavya", "language": "hi-IN", "label": "Kavya"},
    ]


@pytest.mark.asyncio
async def test_voice_discovery_derives_language_from_a_flat_voice_list(monkeypatch: pytest.MonkeyPatch) -> None:
    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"en-US": ["Magpie-Multilingual.EN-US.Aria"]})

    patch_transport(monkeypatch, handler)
    provider = NvidiaSpeechProvider("test-key", "grpc.example:443", "test-function", "multi", "https://tts.example/v1/audio")
    options = await provider.list_voices()
    assert options["languages"] == ["en-US"]
    assert options["voices"][0]["language"] == "en-US"


@pytest.mark.asyncio
async def test_speech_synthesis_returns_only_valid_wav(monkeypatch: pytest.MonkeyPatch) -> None:
    wav = wav_recording(rate=44_100)

    async def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://tts.example/v1/audio/synthesize"
        assert request.headers["authorization"] == "Bearer test-key"
        assert request.headers["content-type"].startswith("multipart/form-data;")
        assert b'name="language"\r\n\r\nen-US\r\n' in request.content
        assert b'name="voice"\r\n\r\nMagpie-Multilingual.EN-US.Aria\r\n' in request.content
        assert b'name="sample_rate_hz"\r\n\r\n44100\r\n' in request.content
        return httpx.Response(200, content=wav, headers={"content-type": "audio/wav"})

    patch_transport(monkeypatch, handler)
    provider = NvidiaSpeechProvider("test-key", "grpc.example:443", "test-function", "multi", "https://tts.example/v1/audio")
    assert await provider.synthesize("Hello.", "en-US", "Magpie-Multilingual.EN-US.Aria") == wav


@pytest.mark.asyncio
async def test_speech_provider_rejects_missing_key_bad_audio_and_untrusted_voice() -> None:
    provider = NvidiaSpeechProvider(None, "grpc.example:443", "test-function", "multi", "https://tts.example/v1/audio")
    with pytest.raises(ProviderError, match="NVIDIA_API_KEY"):
        await provider.list_voices()

    provider = NvidiaSpeechProvider("test-key", "grpc.example:443", "test-function", "multi", "https://tts.example/v1/audio")
    with pytest.raises(ProviderError, match="mono, 16 kHz PCM WAV"):
        await provider.transcribe(b"not audio")
    with pytest.raises(ProviderError, match="mono, 16 kHz PCM WAV"):
        await provider.transcribe(wav_recording(rate=44_100))
    with pytest.raises(ProviderError, match="available NVIDIA voices"):
        await provider.synthesize("Hello.", "en-US", "https://attacker.example/steal")
    with pytest.raises(ProviderError, match="matches the selected language"):
        await provider.synthesize("Hello.", "hi-IN", "Magpie-Multilingual.EN-US.Aria")
