
from app.core.config import settings
from app.llm.provider import MultiPlatformProvider, NvidiaProvider


def get_provider() -> MultiPlatformProvider:
    providers = {
        name: NvidiaProvider(
            api_key=keys,
            base_url=base_url,
            max_output_tokens=settings.llm_max_output_tokens,
            provider_name=name,
        )
        for name, (keys, base_url) in settings.llm_provider_configs.items()
        if keys
    }
    return MultiPlatformProvider(providers)
