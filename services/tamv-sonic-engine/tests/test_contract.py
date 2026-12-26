from fastapi.testclient import TestClient

import tamv_sonic_engine.main as service
from tamv_sonic_engine.main import GenerateInput


def test_generation_contract_accepts_allowlisted_https_callback(monkeypatch):
    monkeypatch.setenv("TAMV_SONIC_CALLBACK_HOSTS", "app.example.com")
    request = GenerateInput(
        prompt="ambient instrumental",
        duration_seconds=20,
        callback_url="https://app.example.com/api/callback?songId=abc&sig=def&exp=123&nonce=ghi",
    )
    assert request.duration_seconds == 20


def test_generation_contract_rejects_unlisted_callback_host(monkeypatch):
    monkeypatch.setenv("TAMV_SONIC_CALLBACK_HOSTS", "app.example.com")
    try:
        GenerateInput(prompt="test", callback_url="https://attacker.example/api/callback")
    except ValueError:
        return
    raise AssertionError("unlisted callback host must be rejected")


def test_generation_endpoint_rejects_missing_bearer_token(monkeypatch):
    monkeypatch.setenv("TAMV_SONIC_ENGINE_TOKEN", "x" * 40)
    monkeypatch.setenv("TAMV_SONIC_CALLBACK_HOSTS", "app.example.com")
    client = TestClient(service.app)
    response = client.post(
        "/v1/generate",
        json={
            "prompt": "ambient instrumental",
            "duration_seconds": 15,
            "callback_url": "https://app.example.com/api/callback?songId=abc&sig=def&exp=123&nonce=ghi",
        },
    )
    assert response.status_code == 401
    assert response.json()["detail"]["code"] == "unauthorized"


def test_service_fails_closed_without_internal_secret(monkeypatch):
    monkeypatch.delenv("TAMV_SONIC_ENGINE_TOKEN", raising=False)
    client = TestClient(service.app)
    response = client.get("/v1/backends")
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "service_secret_not_configured"


def test_health_returns_503_when_redis_is_unavailable(monkeypatch):
    def unavailable():
        raise RuntimeError("redis down")
    monkeypatch.setattr(service, "_redis", unavailable)
    response = TestClient(service.app).get("/health")
    assert response.status_code == 503
    assert response.json()["status"] == "degraded"
