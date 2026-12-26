from __future__ import annotations

import hmac
import os

from fastapi import Depends, FastAPI, Header, HTTPException, status
from pydantic import BaseModel, Field, HttpUrl, field_validator
from redis import Redis
from rq import Queue

app = FastAPI(title="TAMV Sonic Engine", version="0.1.0", docs_url=None, redoc_url=None)


def _redis() -> Redis:
    url = os.environ.get("REDIS_URL", "").strip()
    if not url:
        raise HTTPException(status_code=503, detail={"code": "queue_not_configured"})
    return Redis.from_url(url, socket_connect_timeout=2, socket_timeout=2, decode_responses=False)


def _auth(authorization: str | None = Header(default=None)) -> None:
    expected = os.environ.get("TAMV_SONIC_ENGINE_TOKEN", "")
    if len(expected) < 32:
        raise HTTPException(status_code=503, detail={"code": "service_secret_not_configured"})
    supplied = authorization.removeprefix("Bearer ").strip() if authorization else ""
    if not supplied or not hmac.compare_digest(supplied, expected):
        raise HTTPException(status_code=401, detail={"code": "unauthorized"})


class GenerateInput(BaseModel):
    prompt: str = Field(min_length=1, max_length=2000)
    lyrics: str | None = Field(default=None, max_length=4000)
    instrumental: bool = True
    duration_seconds: int = Field(default=30, ge=5, le=120)
    title: str | None = Field(default=None, max_length=80)
    genre: str | None = Field(default=None, max_length=60)
    callback_url: HttpUrl

    @field_validator("callback_url")
    @classmethod
    def callback_must_be_https_and_allowlisted(cls, value: HttpUrl) -> HttpUrl:
        if value.scheme != "https":
            raise ValueError("callback_url must use HTTPS")
        hosts = {h.strip().lower() for h in os.environ.get("TAMV_SONIC_CALLBACK_HOSTS", "").split(",") if h.strip()}
        if not hosts or (value.host or "").lower() not in hosts:
            raise ValueError("callback host is not in TAMV_SONIC_CALLBACK_HOSTS allowlist")
        return value


@app.get("/health")
def health() -> dict:
    try:
        ok = bool(_redis().ping())
    except Exception:
        ok = False
    return {"service": "tamv-sonic-engine", "status": "ready" if ok else "degraded", "queue": ok}


@app.get("/v1/backends", dependencies=[Depends(_auth)])
def backends() -> dict:
    return {
        "selected": "transformers-musicgen",
        "model": os.environ.get("TAMV_SONIC_MUSICGEN_MODEL", "facebook/musicgen-small"),
        "available": bool(os.environ.get("REDIS_URL") and (os.environ.get("S3_ENDPOINT") or os.environ.get("AWS_ENDPOINT_URL_S3")) and (os.environ.get("S3_PUBLIC_ENDPOINT") or os.environ.get("S3_ENDPOINT") or os.environ.get("AWS_ENDPOINT_URL_S3"))),
        "capabilities": ["text-to-audio", "instrumental", "async-callback"],
        "limitations": ["voice-generation-not-guaranteed", "stems-not-included", "model-license-must-be-verified"],
    }


@app.post("/v1/generate", status_code=status.HTTP_202_ACCEPTED, dependencies=[Depends(_auth)])
def generate(payload: GenerateInput) -> dict:
    try:
        redis = _redis()
        redis.ping()
        queue = Queue("tamv-sonic", connection=redis, default_timeout=1800)
        from uuid import uuid4
        task_id = str(uuid4())
        queue.enqueue(
            "tamv_sonic_engine.worker.run_generation",
            {**payload.model_dump(mode="json"), "task_id": task_id},
            job_id=task_id,
            job_timeout=1800,
            result_ttl=86400,
            failure_ttl=604800,
        )
        return {"taskId": task_id, "status": "queued", "provider": "sonic", "model": os.environ.get("TAMV_SONIC_MUSICGEN_MODEL", "facebook/musicgen-small")}
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=503, detail={"code": "queue_unavailable"}) from None
