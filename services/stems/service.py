"""Servicio privado de separación en stems con Demucs (open source, MIT).

Demucs (https://github.com/facebookresearch/demucs) separa una mezcla en sus
fuentes (voces, batería, bajo y otros). Este proceso no se ejecuta dentro de
Next.js ni en Vercel: la app lo llama por HTTPS privado con un token interno.

Seguridad:
- sin `STEMS_INTERNAL_TOKEN` el servicio rechaza todo (falla cerrado);
- el cuerpo se lee con un límite duro y sólo se aceptan WAV PCM/float reales;
- el token se compara en tiempo constante y nunca se registra;
- la inferencia se serializa para no agotar la memoria con peticiones paralelas.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import io
import logging
import os
import threading
import time
from functools import lru_cache
from typing import Any

import numpy as np
import soundfile as sf
import torch
import torchaudio.functional as torchaudio_functional
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from prometheus_client import Counter, Histogram, CONTENT_TYPE_LATEST, generate_latest
from pydantic import BaseModel, ConfigDict, Field, ValidationError

try:  # Demucs >= 4.0.1
    from demucs import __version__ as DEMUCS_VERSION
    from demucs.apply import apply_model
    from demucs.pretrained import get_model
except Exception:  # pragma: no cover - se reporta en /healthz
    DEMUCS_VERSION = "unknown"
    apply_model = None  # type: ignore[assignment]
    get_model = None  # type: ignore[assignment]

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
log = logging.getLogger("tamv.stems")

TOKEN = os.getenv("STEMS_INTERNAL_TOKEN", "").strip()
MODEL_NAME = os.getenv("STEMS_MODEL", "htdemucs").strip()
DEVICE = os.getenv("STEMS_DEVICE", "").strip() or ("cuda" if torch.cuda.is_available() else "cpu")
MAX_DURATION_SECONDS = int(os.getenv("STEMS_MAX_DURATION_SECONDS", "120"))
MAX_BODY_BYTES = int(os.getenv("STEMS_MAX_BODY_BYTES", str(36 * 1024 * 1024)))
MAX_AUDIO_BYTES = int(os.getenv("STEMS_MAX_AUDIO_BYTES", str(25 * 1024 * 1024)))
MODEL_LICENSE = "MIT (Demucs, Meta Platforms, Inc.)"
MODEL_LICENSE_URL = "https://github.com/facebookresearch/demucs/blob/main/LICENSE"

STEM_LABELS = {
    "vocals": "Voces",
    "drums": "Batería",
    "bass": "Bajo",
    "other": "Otros",
    "piano": "Piano",
    "guitar": "Guitarra",
}

app = FastAPI(title="TAMV Stems (Demucs)", version="1.0.0", docs_url=None, redoc_url=None)

separations_total = Counter("tamv_stems_separations_total", "Separations", ["model", "status"])
separation_seconds = Histogram(
    "tamv_stems_separation_seconds",
    "Separation duration",
    ["model"],
    buckets=(1, 5, 10, 30, 60, 120, 300, 600),
)

_MODEL_LOCK = threading.Lock()
_INFERENCE_LOCK = threading.Lock()


@lru_cache(maxsize=1)
def _load_model() -> Any:
    if get_model is None:
        raise RuntimeError("demucs no está instalado")
    log.info("Loading Demucs model=%s device=%s", MODEL_NAME, DEVICE)
    model = get_model(MODEL_NAME)
    model.eval()
    model.to(DEVICE)
    return model


class SeparateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    taskId: str | None = Field(default=None, max_length=128)
    filename: str | None = Field(default=None, max_length=200)
    audioBase64: str = Field(min_length=44)


def _authorized(authorization: str | None) -> bool:
    if not TOKEN or not authorization:
        return False
    return hmac.compare_digest(authorization, f"Bearer {TOKEN}")


async def _read_bounded(request: Request, limit: int) -> bytes:
    declared = request.headers.get("content-length")
    if declared:
        try:
            if int(declared) > limit:
                raise HTTPException(status_code=413, detail="El cuerpo supera el límite permitido.")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Content-Length inválido.") from exc
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise HTTPException(status_code=413, detail="El cuerpo supera el límite permitido.")
        chunks.append(chunk)
    if not chunks:
        raise HTTPException(status_code=400, detail="El cuerpo está vacío.")
    return b"".join(chunks)


def _decode_wav(audio_bytes: bytes) -> tuple[np.ndarray, int]:
    """Devuelve (muestras, sample_rate) en float32 con forma (samples, channels)."""
    if len(audio_bytes) < 44 or audio_bytes[:4] != b"RIFF" or audio_bytes[8:12] != b"WAVE":
        raise HTTPException(status_code=415, detail="Sólo se admite audio WAV (RIFF/WAVE).")
    try:
        info = sf.info(io.BytesIO(audio_bytes))
    except Exception as exc:
        raise HTTPException(status_code=415, detail="El archivo WAV está dañado o no es válido.") from exc
    if info.format != "WAV":
        raise HTTPException(status_code=415, detail="Sólo se admite audio WAV (RIFF/WAVE).")
    if info.frames <= 0 or info.samplerate <= 0:
        raise HTTPException(status_code=422, detail="El WAV no contiene muestras.")
    duration = info.frames / float(info.samplerate)
    if duration > MAX_DURATION_SECONDS:
        raise HTTPException(
            status_code=422,
            detail=f"El audio dura {duration:.1f} s y el máximo para separar es {MAX_DURATION_SECONDS} s.",
        )
    try:
        data, sample_rate = sf.read(io.BytesIO(audio_bytes), dtype="float32", always_2d=True)
    except Exception as exc:
        raise HTTPException(status_code=415, detail="No se pudo decodificar el WAV.") from exc
    if data.size == 0:
        raise HTTPException(status_code=422, detail="El WAV no contiene muestras.")
    return data.astype(np.float32, copy=False), int(sample_rate)


def _prepare_mix(data: np.ndarray, sample_rate: int, target_rate: int, target_channels: int) -> torch.Tensor:
    if data.shape[1] == 1 and target_channels > 1:
        data = np.repeat(data, target_channels, axis=1)
    elif data.shape[1] > target_channels:
        data = data[:, :target_channels]
    mix = torch.from_numpy(data.T.copy())
    if sample_rate != target_rate:
        mix = torchaudio_functional.resample(mix, sample_rate, target_rate)
    return mix


def _stem_stats(waveform: np.ndarray) -> dict[str, Any]:
    peak = max(float(np.max(np.abs(waveform))), 1e-12)
    rms = max(float(np.sqrt(np.mean(np.square(waveform)))), 1e-12)
    return {
        "peakDb": round(20.0 * float(np.log10(peak)), 3),
        "rmsDb": round(20.0 * float(np.log10(rms)), 3),
    }


def _encode_wav(samples: np.ndarray, sample_rate: int) -> bytes:
    clipped = np.clip(samples, -1.0, 1.0).astype(np.float32, copy=False)
    buffer = io.BytesIO()
    sf.write(buffer, clipped.T, sample_rate, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


@app.get("/metrics")
def metrics() -> Response:
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)


@app.get("/healthz")
def health() -> Response:
    payload = {
        "status": "ok" if TOKEN and get_model is not None else "misconfigured",
        "service": "stems",
        "engine": "demucs",
        "engineVersion": DEMUCS_VERSION,
        "model": MODEL_NAME,
        "device": DEVICE,
        "modelLoaded": _load_model.cache_info().currsize > 0,
        "authRequired": True,
        "maxDurationSeconds": MAX_DURATION_SECONDS,
        "maxAudioBytes": MAX_AUDIO_BYTES,
        "license": MODEL_LICENSE,
        "licenseUrl": MODEL_LICENSE_URL,
    }
    return JSONResponse(payload, status_code=200 if payload["status"] == "ok" else 503)


@app.post("/v1/separate")
async def separate(request: Request, authorization: str | None = Header(default=None)) -> JSONResponse:
    if not _authorized(authorization):
        raise HTTPException(status_code=401, detail="Unauthorized")
    if get_model is None:
        raise HTTPException(status_code=503, detail="El motor Demucs no está disponible en este proceso.")

    raw = await _read_bounded(request, MAX_BODY_BYTES)
    try:
        body = SeparateRequest.model_validate_json(raw)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail="Solicitud inválida.") from exc

    try:
        audio_bytes = base64.b64decode(body.audioBase64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="`audioBase64` no es base64 válido.") from exc
    if not audio_bytes or len(audio_bytes) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="El audio supera el límite permitido.")

    data, sample_rate = _decode_wav(audio_bytes)
    started = time.monotonic()

    try:
        with _MODEL_LOCK:
            model = _load_model()
        target_rate = int(getattr(model, "samplerate", 44_100))
        target_channels = int(getattr(model, "audio_channels", 2))
        mix = _prepare_mix(data, sample_rate, target_rate, target_channels)

        reference = mix.mean(0)
        std = reference.std()
        if float(std) < 1e-8:
            std = torch.tensor(1.0)
        normalized = (mix - reference.mean()) / std

        with _INFERENCE_LOCK, torch.inference_mode():
            sources = apply_model(
                model,
                normalized[None],
                device=DEVICE,
                shifts=0,
                split=True,
                overlap=0.25,
                progress=False,
                num_workers=0,
            )
        sources = (sources * std + reference.mean()).clamp(-1.0, 1.0)[0]

        source_names = list(getattr(model, "sources", []))
        order = {"vocals": 0, "drums": 1, "bass": 2, "other": 3}
        indexed = list(enumerate(source_names))
        indexed.sort(key=lambda item: (order.get(item[1], 99), item[0]))

        stems: list[dict[str, Any]] = []
        for index, name in indexed:
            stem_tensor = sources[index]
            stem_array = stem_tensor.detach().cpu().float().numpy()
            wav_bytes = _encode_wav(stem_array, target_rate)
            stats = _stem_stats(stem_array)
            stems.append(
                {
                    "name": name,
                    "label": STEM_LABELS.get(name, name.capitalize()),
                    "format": "wav",
                    "mimeType": "audio/wav",
                    "sampleRate": target_rate,
                    "channels": int(stem_array.shape[0]),
                    "durationSeconds": round(float(stem_array.shape[-1]) / target_rate, 3),
                    "byteSize": len(wav_bytes),
                    "contentHash": hashlib.sha256(wav_bytes).hexdigest(),
                    "audioBase64": base64.b64encode(wav_bytes).decode("ascii"),
                    **stats,
                }
            )

        separations_total.labels(model=MODEL_NAME, status="success").inc()
        separation_seconds.labels(model=MODEL_NAME).observe(time.monotonic() - started)
        return JSONResponse(
            {
                "taskId": body.taskId,
                "provider": "demucs",
                "engine": "demucs",
                "engineVersion": DEMUCS_VERSION,
                "model": MODEL_NAME,
                "device": DEVICE,
                "license": MODEL_LICENSE,
                "licenseUrl": MODEL_LICENSE_URL,
                "durationSeconds": round(float(sources.shape[-1]) / target_rate, 3),
                "sampleRate": target_rate,
                "sourceSampleRate": sample_rate,
                "stems": stems,
            }
        )
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001 - respuesta genérica sin filtrar detalles internos
        separations_total.labels(model=MODEL_NAME, status="error").inc()
        separation_seconds.labels(model=MODEL_NAME).observe(time.monotonic() - started)
        log.exception("Stem separation failed (%s)", type(exc).__name__)
        raise HTTPException(status_code=500, detail="La separación falló en el servicio.") from exc
