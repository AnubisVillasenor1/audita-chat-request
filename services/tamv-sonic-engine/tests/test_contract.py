from tamv_sonic_engine.main import GenerateInput


def test_generation_contract_accepts_allowlisted_https_callback(monkeypatch):
    monkeypatch.setenv("TAMV_SONIC_CALLBACK_HOSTS", "app.example.com")
    request = GenerateInput(
        prompt="ambient instrumental",
        duration_seconds=20,
        callback_url="https://app.example.com/api/generate/callback?songId=abc&sig=def&exp=123&nonce=ghi",
    )
    assert request.duration_seconds == 20


def test_generation_contract_rejects_unlisted_callback_host(monkeypatch):
    monkeypatch.setenv("TAMV_SONIC_CALLBACK_HOSTS", "app.example.com")
    try:
        GenerateInput(prompt="test", callback_url="https://attacker.example/api/callback")
    except ValueError:
        return
    raise AssertionError("unlisted callback host must be rejected")
