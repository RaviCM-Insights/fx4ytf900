import base64
from io import BytesIO
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import settings
from app.llm.dependencies import get_provider
from tests.conftest import csrf, register


class CallProvider:
    def __init__(self):
        self.requests = []

    async def list_models(self):
        return ["local::call-model"]

    async def stream_text(self, model, instructions, history, images=()):
        self.requests.append((model, instructions, history, images))
        yield "A grounded answer."


def test_call_lifecycle_is_owned_and_retryable(client: TestClient, monkeypatch):
    monkeypatch.setattr(settings, "nvidia_model", "auto")
    assert client.get("/call-sessions").status_code == 401
    headers = csrf(register(client))
    payload = {"id": str(uuid4()), "title": "Engineer", "company": "Example", "mode": "mock"}
    assert client.post("/call-sessions", json=payload).status_code == 403
    url = "/call-sessions/" + client.post("/call-sessions", json=payload, headers=headers).json()["id"]
    assert client.post("/call-sessions", json=payload, headers=headers).status_code == 201
    assert len(client.get("/call-sessions").json()) == 1
    assert client.post(url + "/end", headers=headers).status_code == 409
    speech = {"id": str(uuid4()), "kind": "tab", "text": "What is our objective?"}
    assert client.post(url + "/entries", json=speech, headers=headers).status_code == 409
    start = client.post(url + "/start", headers=headers).json()
    assert start["state"] == "live"
    assert client.post(url + "/start", headers=headers).json()["started_at"] == start["started_at"]
    for _ in range(2):
        assert client.post(url + "/entries", json=speech, headers=headers).status_code == 200
    provider = CallProvider()
    client.app.dependency_overrides[get_provider] = lambda: provider
    question = {"id": str(uuid4()), "action": "mock", "text": "Ask a practice question."}
    for _ in range(2):
        assert client.post(url + "/assist", json=question, headers=headers).json()["reply"] == "A grounded answer."
    assert len(provider.requests) == 1
    assert provider.requests[0][0] == "local::call-model"
    assert provider.requests[0][2][-2]["content"] == speech["text"]
    assert "practice interviewer" in provider.requests[0][1]
    assert client.post(url + "/end", headers=headers).json()["state"] == "ended"
    assert client.post(url + "/start", headers=headers).status_code == 409
    assert client.post(url + "/entries", json={**speech, "id": str(uuid4())}, headers=headers).status_code == 409
    assert len(client.get(url).json()["entries"]) == 2
    assert client.get("/conversations").json() == []
    assert len(client.get("/account/export").json()["call_sessions"][0]["entries"]) == 2
    other = csrf(register(client, "other@example.com"))
    assert client.get("/call-sessions").json() == []
    assert client.get(url).status_code == 404
    assert client.post(url + "/assist", json=question, headers=other).status_code == 404
    assert client.post(url + "/entries", json=speech, headers=other).status_code == 404


def test_private_call_uses_transient_context_and_validates_screenshots(client: TestClient):
    headers = csrf(register(client))
    provider = CallProvider()
    client.app.dependency_overrides[get_provider] = lambda: provider
    session = client.post("/call-sessions", json={"title": "Review", "mode": "regular", "save_transcript": False}, headers=headers).json()
    url = "/call-sessions/" + session["id"]
    client.post(url + "/start", headers=headers)
    speech = {"id": str(uuid4()), "kind": "microphone", "text": "Private notes"}
    assert client.post(url + "/entries", json=speech, headers=headers).status_code == 409
    payload = {"id": str(uuid4()), "text": "Describe the diagram", "action": "screenshot",
               "context": [{"text": "Private question", "reply": "Private reply"}]}
    assert client.post(url + "/assist", json={**payload, "image": "abcd"}, headers=headers).status_code == 422
    buf = BytesIO()
    Image.new("RGB", (8, 8), "white").save(buf, format="PNG")
    payload["image"] = base64.b64encode(buf.getvalue()).decode("ascii")
    response = client.post(url + "/assist", json=payload, headers=headers)
    assert response.status_code == 200
    assert provider.requests[0][3] == [("image/png", buf.getvalue())]
    assert provider.requests[0][2][-2] == {"role": "assistant", "content": "Private reply"}
    client.post(url + "/end", headers=headers)
    assert client.get(url).json()["entries"] == []
    assert "Private reply" not in client.get("/account/export").text
