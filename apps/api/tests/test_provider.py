import json

import httpx
import pytest

from app.llm.provider import MultiPlatformProvider, NvidiaProvider, ProviderError


def patch_transport(monkeypatch: pytest.MonkeyPatch, handler) -> None:
    original_client = httpx.AsyncClient
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        "app.llm.provider.httpx.AsyncClient",
        lambda **kwargs: original_client(transport=transport, **kwargs),
    )


@pytest.mark.asyncio
async def test_nvidia_stream_sends_chat_request_and_requires_done_marker(monkeypatch: pytest.MonkeyPatch) -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url == "https://integrate.api.nvidia.com/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer test-key"
        assert request.headers["accept"] == "text/event-stream"
        body = json.loads(request.content)
        assert body["model"] == "nvidia/test-model"
        assert body["max_tokens"] == 512
        assert body["messages"][0] == {"role": "system", "content": "Be helpful"}
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text='data: {"choices":[{"delta":{"content":"NVIDIA response."}}]}\n\ndata: [DONE]\n\n',
        )

    patch_transport(monkeypatch, handler)
    provider = NvidiaProvider("test-key", "https://integrate.api.nvidia.com/v1", max_output_tokens=512)
    chunks = [chunk async for chunk in provider.stream_text("nvidia/test-model", "Be helpful", [{"role": "user", "content": "Hi"}])]
    assert chunks == ["NVIDIA response."]


@pytest.mark.asyncio
async def test_nvidia_stream_rejects_missing_done_marker(monkeypatch: pytest.MonkeyPatch) -> None:
    async def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n')

    patch_transport(monkeypatch, handler)
    provider = NvidiaProvider("test-key", "https://integrate.api.nvidia.com/v1")
    with pytest.raises(ProviderError, match="NVIDIA ended the response"):
        _ = [chunk async for chunk in provider.stream_text("nvidia/test-model", "Be helpful", [])]


@pytest.mark.asyncio
async def test_nvidia_provider_requires_api_key() -> None:
    provider = NvidiaProvider(None, "https://integrate.api.nvidia.com/v1")
    with pytest.raises(ProviderError, match="NVIDIA_API_KEY"):
        await provider.list_models()


@pytest.mark.asyncio
async def test_nvidia_model_list_uses_authenticated_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url == "https://integrate.api.nvidia.com/v1/models"
        assert request.headers["authorization"] == "Bearer test-key"
        return httpx.Response(200, json={"data": [{"id": "nvidia/model-b"}, {"id": "nvidia/model-a"}]})

    patch_transport(monkeypatch, handler)
    provider = NvidiaProvider("test-key", "https://integrate.api.nvidia.com/v1/")
    assert await provider.list_models() == ["nvidia/model-a", "nvidia/model-b"]


@pytest.mark.asyncio
async def test_model_list_combines_models_from_valid_keys_and_skips_rejected_key(monkeypatch: pytest.MonkeyPatch) -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        key = request.headers["authorization"]
        if key == "Bearer invalid-key":
            return httpx.Response(401)
        if key == "Bearer second-key":
            return httpx.Response(200, json={"data": [{"id": "provider/model-b"}]})
        return httpx.Response(200, json={"data": [{"id": "provider/model-a"}, {"id": "provider/model-b"}]})

    patch_transport(monkeypatch, handler)
    provider = NvidiaProvider(["invalid-key", "second-key", "third-key"], "https://integrate.api.nvidia.com/v1")
    assert await provider.list_models() == ["provider/model-a", "provider/model-b"]


@pytest.mark.asyncio
async def test_chat_tries_next_key_when_model_is_unavailable_for_first_key(monkeypatch: pytest.MonkeyPatch) -> None:
    observed_keys: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        key = request.headers["authorization"]
        observed_keys.append(key)
        if key == "Bearer first-key":
            return httpx.Response(404)
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text='data: {"choices":[{"delta":{"content":"Works."}}]}\n\ndata: [DONE]\n\n',
        )

    patch_transport(monkeypatch, handler)
    provider = NvidiaProvider(["first-key", "second-key"], "https://integrate.api.nvidia.com/v1")
    chunks = [chunk async for chunk in provider.stream_text("provider/model", "Be helpful", [{"role": "user", "content": "Hi"}])]

    assert chunks == ["Works."]
    assert observed_keys == ["Bearer first-key", "Bearer second-key"]


@pytest.mark.asyncio
async def test_multi_platform_provider_lists_namespaced_models_and_routes_chat(monkeypatch: pytest.MonkeyPatch) -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/models"):
            model = "gpt-example" if request.headers["authorization"] == "Bearer openai-key" else "gemini-example"
            return httpx.Response(200, json={"data": [{"id": model}]})
        body = json.loads(request.content)
        assert body["model"] == "gpt-example"
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text='data: {"choices":[{"delta":{"content":"OpenAI response."}}]}\n\ndata: [DONE]\n\n',
        )

    patch_transport(monkeypatch, handler)
    provider = MultiPlatformProvider({
        "OpenAI": NvidiaProvider("openai-key", "https://api.openai.com/v1", provider_name="OpenAI"),
        "Google": NvidiaProvider("google-key", "https://generativelanguage.googleapis.com/v1beta/openai", provider_name="Google"),
    })

    assert await provider.list_models() == ["google::gemini-example", "openai::gpt-example"]
    chunks = [chunk async for chunk in provider.stream_text("openai::gpt-example", "Be helpful", [{"role": "user", "content": "Hi"}])]
    assert chunks == ["OpenAI response."]
