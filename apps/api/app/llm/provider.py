import base64
import json
from collections.abc import AsyncIterator, Sequence
from typing import Protocol

import httpx


class ProviderError(Exception):
    def __init__(self, code: str, message: str):
        self.code = code
        self.message = message
        super().__init__(message)


class LLMProvider(Protocol):
    async def stream_text(
        self,
        model: str,
        instructions: str,
        history: Sequence[dict],
        images: Sequence[tuple[str, bytes]] = (),
    ) -> AsyncIterator[str]: ...

    async def list_models(self) -> list[str]: ...


class NvidiaProvider:
    def __init__(
        self,
        api_key: str | Sequence[str] | None,
        base_url: str,
        max_output_tokens: int = 2_048,
        provider_name: str = "NVIDIA",
    ):
        candidates = [api_key] if isinstance(api_key, str) else list(api_key or [])
        self.api_keys = tuple(dict.fromkeys(key.strip() for key in candidates if isinstance(key, str) and key.strip()))[:10]
        self.base_url = base_url.rstrip("/")
        self.max_output_tokens = max_output_tokens
        self.provider_name = provider_name

    def _headers(self, api_key: str | None = None) -> dict[str, str]:
        key = api_key or (self.api_keys[0] if self.api_keys else None)
        if not key:
            key_names = "NVIDIA_API_KEY or NVIDIA_API_KEYS" if self.provider_name == "NVIDIA" else f"{self.provider_name.upper()}_API_KEY or {self.provider_name.upper()}_API_KEYS"
            raise ProviderError(
                "provider_not_configured",
                f"Set {key_names} in the API environment to enable chat responses."
            )
        return {"Authorization": f"Bearer {key}", "Accept": "application/json"}

    def _check_response(self, response: httpx.Response) -> None:
        if response.is_success:
            return
        if response.status_code == 401 or response.status_code == 403:
            raise ProviderError(
                "provider_auth_error",
                f"{self.provider_name} rejected the configured API key. Check its API key and base URL."
            )
        if response.status_code == 429:
            raise ProviderError("provider_rate_limited", f"The {self.provider_name} API rate limit was reached. Wait a moment and retry.")
        if response.status_code in {400, 404, 422}:
            raise ProviderError(
                "provider_model_error",
                f"{self.provider_name} rejected this chat request. Choose a model listed for this provider account, then retry.",
            )
        raise ProviderError("provider_unavailable", f"The {self.provider_name} API returned an error. Retry shortly.")

    async def stream_text(
        self,
        model: str,
        instructions: str,
        history: Sequence[dict],
        images: Sequence[tuple[str, bytes]] = (),
    ) -> AsyncIterator[str]:
        messages = [{"role": "system", "content": instructions}, *history]
        if images:
            last_user = next((index for index in range(len(messages) - 1, 0, -1) if messages[index].get("role") == "user"), None)
            if last_user is None:
                raise ProviderError("image_context_missing", "Add a question with the image and try again.")
            original_text = messages[last_user].get("content", "")
            content = [{"type": "text", "text": original_text}]
            for mime_type, image_bytes in images:
                image_data = base64.b64encode(image_bytes).decode("ascii")
                content.append({"type": "image_url", "image_url": {"url": f"data:{mime_type};base64,{image_data}"}})
            messages[last_user] = {**messages[last_user], "content": content}
        payload = {
            "model": model,
            "messages": messages,
            "max_tokens": self.max_output_tokens,
            "stream": True,
        }
        if not self.api_keys:
            self._headers()
        last_retryable_error: ProviderError | None = None
        for key_index, api_key in enumerate(self.api_keys):
            headers = self._headers(api_key)
            headers["Accept"] = "text/event-stream"
            completed = False
            emitted = False
            try:
                async with httpx.AsyncClient(timeout=httpx.Timeout(60.0, connect=10.0)) as client:
                    async with client.stream(
                        "POST", f"{self.base_url}/chat/completions", headers=headers, json=payload
                    ) as response:
                        self._check_response(response)
                        async for line in response.aiter_lines():
                            if not line.startswith("data:"):
                                continue
                            data = line[5:].strip()
                            if data == "[DONE]":
                                completed = True
                                break
                            try:
                                event = json.loads(data)
                            except json.JSONDecodeError:
                                continue

                            choices = event.get("choices") or []
                            if not choices:
                                continue
                            delta = choices[0].get("delta") or {}
                            content = delta.get("content")
                            if isinstance(content, str) and content:
                                emitted = True
                                yield content
                        if not completed:
                            raise ProviderError("provider_incomplete", f"{self.provider_name} ended the response before completing it. Retry the message.")
                        return
            except ProviderError as exc:
                retryable = exc.code in {"provider_auth_error", "provider_rate_limited", "provider_model_error"}
                if emitted or not retryable or key_index == len(self.api_keys) - 1:
                    raise
                last_retryable_error = exc
            except httpx.TimeoutException as exc:
                raise ProviderError("provider_timeout", f"The {self.provider_name} API timed out. Retry the message.") from exc
            except httpx.RequestError as exc:
                raise ProviderError("provider_unavailable", f"The {self.provider_name} API could not be reached. Check the server connection and retry.") from exc
        if last_retryable_error is not None:
            raise last_retryable_error

    async def list_models(self) -> list[str]:
        if not self.api_keys:
            self._headers()
        model_ids: set[str] = set()
        failures: list[ProviderError] = []
        for api_key in self.api_keys:
            try:
                async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0)) as client:
                    model_ids.update(await self._list_models_for_key(client, api_key))
            except ProviderError as exc:
                failures.append(exc)
        if model_ids:
            return sorted(model_ids)
        if failures:
            raise failures[-1]
        self._headers()
        return []

    async def _list_models_for_key(self, client: httpx.AsyncClient, api_key: str) -> set[str]:
        headers = self._headers(api_key)
        model_ids: set[str] = set()
        after: str | None = None
        try:
            for _ in range(100):
                params = {"after": after} if after else None
                response = await client.get(f"{self.base_url}/models", headers=headers, params=params)
                self._check_response(response)
                payload = response.json()
                if not isinstance(payload, dict):
                    raise ProviderError("provider_error", f"{self.provider_name} returned an invalid model list.")

                data = payload.get("data")
                if data is None:
                    data = payload.get("models")
                if not isinstance(data, list):
                    raise ProviderError("provider_error", f"{self.provider_name} returned an invalid model list.")

                page_ids = [
                    item["id"].strip()
                    for item in data
                    if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip()
                ]
                model_ids.update(page_ids)
                if not payload.get("has_more", False):
                    return model_ids

                next_after = payload.get("last_id") or (page_ids[-1] if page_ids else None)
                if not isinstance(next_after, str) or not next_after or next_after == after:
                    raise ProviderError("provider_error", f"{self.provider_name} returned an incomplete model list.")
                after = next_after

            raise ProviderError("provider_error", f"{self.provider_name} model list exceeded the pagination limit.")
        except httpx.TimeoutException as exc:
            raise ProviderError("provider_timeout", f"The {self.provider_name} API timed out while loading models.") from exc
        except httpx.RequestError as exc:
            raise ProviderError("provider_unavailable", f"The {self.provider_name} API could not be reached. Check the server and retry.") from exc
        except (ValueError, json.JSONDecodeError) as exc:
            raise ProviderError("provider_error", f"{self.provider_name} returned an invalid model list.") from exc


class MultiPlatformProvider:
    """Routes namespaced model IDs to OpenAI-compatible provider accounts."""

    def __init__(self, providers: dict[str, NvidiaProvider]):
        self.providers = {name.casefold(): provider for name, provider in providers.items() if provider.api_keys}

    async def list_models(self) -> list[str]:
        models: list[str] = []
        failures: list[ProviderError] = []
        for name, provider in self.providers.items():
            try:
                models.extend(f"{name}::{model}" for model in await provider.list_models())
            except ProviderError as exc:
                failures.append(exc)
        if models:
            return sorted(set(models))
        if failures:
            raise failures[0]
        raise ProviderError("provider_not_configured", "Configure an API key for NVIDIA, OpenAI, Google, FreeLLMAPI, OmniRoute, or IteraCompute.")

    async def stream_text(
        self,
        model: str,
        instructions: str,
        history: Sequence[dict],
        images: Sequence[tuple[str, bytes]] = (),
    ) -> AsyncIterator[str]:
        if "::" in model:
            provider_id, model_id = model.split("::", 1)
            provider = self.providers.get(provider_id.casefold())
        else:
            provider = self.providers.get("nvidia") or next(iter(self.providers.values()), None)
            model_id = model
        if provider is None or not model_id:
            raise ProviderError("provider_model_error", "Choose an available model from a configured provider.")
        async for chunk in provider.stream_text(model_id, instructions, history, images=images):
            yield chunk
