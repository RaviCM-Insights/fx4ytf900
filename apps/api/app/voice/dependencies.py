from app.core.config import settings
from app.voice.provider import NvidiaSpeechProvider


def get_speech_provider() -> NvidiaSpeechProvider:
    return NvidiaSpeechProvider(
        api_key=settings.all_nvidia_api_keys[0] if settings.all_nvidia_api_keys else None,
        riva_server=settings.nvidia_riva_server,
        whisper_function_id=settings.nvidia_whisper_function_id,
        asr_language=settings.nvidia_asr_language,
        tts_base_url=settings.nvidia_tts_base_url,
    )
