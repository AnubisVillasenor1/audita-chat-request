"""Private MusicGen inference service. Never expose this port directly to the public internet.

Usa el modelo MusicGen de Meta a través de `transformers` (mismos pesos
`facebook/musicgen-small`, sin la dependencia fijada de audiocraft/xformers que
no se instala en hosts CPU actuales). Es un servicio síncrono: el gateway-worker
lo llama con un token interno y recibe el WAV en la misma respuesta.

Licencias: el código de MusicGen es MIT; los pesos `facebook/musicgen-small`
son CC-BY-NC-4.0 (no comercial). El registro de derechos de la app lo refleja.
"""
from __future__ import annotations

import base64
import hmac
import io
import logging
import os
import threading
import time
from functools import lru_cache
from typing import Any, Literal

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse, Response
from prometheus_client import Counter, Histogram, Info, CONTENT_TYPE_LATEST, generate_latest
from pydantic import BaseModel, Field
from transformers import AutoProcessor, MusicgenForConditionalGeneration

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
log = logging.getLogger("tamv.musicgen")
TOKEN = os.getenv("AUDIOCORE_INTERNAL_TOKEN", "").strip()
MODEL_ID = os.getenv("MUSICGEN_MODEL", "facebook/musicgen-small").strip()
MAX_DURATION = int(os.getenv("MUSICGEN_MAX_DURATION_SECONDS", "30"))
CUDA_AVAILABLE = torch.cuda.is_available()
DEVICE_REQUESTED = os.getenv("MUSICGEN_DEVICE", "auto").strip().lower() or "auto"
DTYPE_REQUESTED = os.getenv("MUSICGEN_DTYPE", "auto").strip().lower() or "auto"

_DTYPES = {
    "auto": torch.float32,
    "fp32": torch.float32,
    "float32": torch.float32,
    "fp16": torch.float16,
    "float16": torch.float16,
    "half": torch.float16,
    "bf16": torch.bfloat16,
    "bfloat16": torch.bfloat16,
}


def _resolve_device(requested: str) -> str:
    if requested == "auto":
        return "cuda" if CUDA_AVAILABLE else "cpu"
    if requested == "cpu":
        return "cpu"
    if requested.startswith("cuda"):
        if not CUDA_AVAILABLE:
            log.warning("MUSICGEN_DEVICE=%s pedido sin CUDA disponible; usando cpu", requested)
            return "cpu"
        try:
            index = torch.device(requested).index
        except (RuntimeError, ValueError):
            log.warning("MUSICGEN_DEVICE=%s no es válido; usando cuda", requested)
            return "cuda"
        if index is not None and index >= torch.cuda.device_count():
            log.warning(
                "MUSICGEN_DEVICE=%s supera las %d GPU visibles; usando cuda:0",
                requested,
                torch.cuda.device_count(),
            )
            return "cuda:0"
        return requested
    log.warning("MUSICGEN_DEVICE=%s desconocido; usando auto", requested)
    return "cuda" if CUDA_AVAILABLE else "cpu"


DEVICE = _resolve_device(DEVICE_REQUESTED)
DTYPE = _DTYPES.get(DTYPE_REQUESTED)
if DTYPE is None:
    log.warning("MUSICGEN_DTYPE=%s desconocido; usando fp32", DTYPE_REQUESTED)
    DTYPE = torch.float32
if DEVICE == "cpu" and DTYPE != torch.float32:
    # En CPU, fp16/bf16 es lento o no está soportado por todas las operaciones;
    # el cálculo en CPU se queda siempre en fp32.
    log.warning("MUSICGEN_DTYPE=%s con device=cpu; usando fp32", DTYPE_REQUESTED)
    DTYPE = torch.float32
PRECISION = {torch.float32: "fp32", torch.float16: "fp16", torch.bfloat16: "bf16"}[DTYPE]

app = FastAPI(title="TAMV MusicGen", version="1.2.0", docs_url=None, redoc_url=None)
generation_total = Counter("tamv_musicgen_generations_total", "MusicGen generations", ["model", "status"])
generation_latency = Histogram(
    "tamv_musicgen_generation_seconds",
    "MusicGen inference duration",
    ["model"],
    buckets=(1, 5, 10, 30, 60, 120, 300, 600),
)
device_info = Info("tamv_musicgen_device", "Dispositivo y precisión de inferencia de MusicGen")
device_info.info({"model": MODEL_ID, "device": DEVICE, "precision": PRECISION})

_MODEL_LOCK = threading.Lock()
_INFERENCE_LOCK = threading.Lock()


class Parameters(BaseModel):
    temperature: float = Field(default=1.0, ge=0, le=1.5)
    guidanceScale: float = Field(default=3.0, ge=1, le=10)
    durationSeconds: int = Field(default=15, ge=5, le=30)
    sampleRate: Literal[32000, 44100, 48000] = 32000
    spectralAnalysis: bool = True
    seed: int | None = Field(default=None, ge=0, le=2147483647)


class GenerationRequest(BaseModel):
    taskId: str
    prompt: str = Field(min_length=3, max_length=2000)
    mode: Literal["instrumental", "vocal", "hybrid"] = "instrumental"
    parameters: Parameters


def _transformers_uses_dtype_kwarg() -> bool:
    from transformers import __version__ as transformers_version

    try:
        major, minor = (int(part) for part in transformers_version.split(".")[:2])
    except (TypeError, ValueError):
        return False
    return (major, minor) >= (4, 56)


@lru_cache(maxsize=1)
def model() -> MusicgenForConditionalGeneration:
    log.info("Loading model=%s device=%s precision=%s", MODEL_ID, DEVICE, PRECISION)
    # `torch_dtype` quedó obsoleto en transformers 4.56 a favor de `dtype`;
    # el requisito admite >=4.46,<5, así que se elige según la versión instalada.
    dtype_kwarg = "dtype" if _transformers_uses_dtype_kwarg() else "torch_dtype"
    loaded = MusicgenForConditionalGeneration.from_pretrained(MODEL_ID, **{dtype_kwarg: DTYPE})
    return loaded.to(DEVICE).eval()


@lru_cache(maxsize=1)
def processor():
    return AutoProcessor.from_pretrained(MODEL_ID)


def _cuda_device_index() -> int:
    if DEVICE.startswith("cuda"):
        return torch.device(DEVICE).index or 0
    return 0


def _gpu_metadata() -> dict[str, Any]:
    metadata: dict[str, Any] = {
        "cudaAvailable": CUDA_AVAILABLE,
        "cudaBuild": torch.version.cuda,
    }
    if CUDA_AVAILABLE and DEVICE.startswith("cuda"):
        index = _cuda_device_index()
        try:
            metadata["deviceName"] = torch.cuda.get_device_name(index)
            capability = torch.cuda.get_device_capability(index)
            metadata["deviceCapability"] = f"{capability[0]}.{capability[1]}"
        except Exception as exc:  # pragma: no cover - diagnóstico best-effort
            log.warning("No se pudo leer la información de la GPU: %s", type(exc).__name__)
    return metadata


def analyse(audio: np.ndarray, sample_rate: int) -> dict:
    mono = audio.mean(axis=0) if audio.ndim == 2 else audio
    mono = mono.astype(np.float32, copy=False)
    sample_peak = max(float(np.max(np.abs(mono))), 1e-12)
    rms = max(float(np.sqrt(np.mean(np.square(mono)))), 1e-12)
    # Four-times oversampling approximates inter-sample true peak; sample peak is reported separately.
    from scipy.signal import resample_poly

    oversampled = resample_poly(mono, up=4, down=1)
    true_peak = max(float(np.max(np.abs(oversampled))), 1e-12)
    result = {
        "samplePeakDb": round(20 * np.log10(sample_peak), 5),
        "truePeakDb": round(20 * np.log10(true_peak), 5),
        "truePeakOversampling": 4,
        "rmsDb": round(20 * np.log10(rms), 5),
        "sampleRate": sample_rate,
        "channels": int(audio.shape[0]) if audio.ndim > 1 else 1,
        "analyzerEngine": "numpy+scipy",
        "analyzerVersion": np.__version__,
        "cqtComputed": False,
        "cqtBins": None,
        "cqtFrames": None,
        "harmonicChroma": None,
    }
    try:
        import librosa

        harmonic = librosa.effects.harmonic(mono)
        cqt = librosa.cqt(y=harmonic, sr=sample_rate)
        chroma = librosa.feature.chroma_cqt(C=np.abs(cqt), sr=sample_rate)
        result["cqtComputed"] = True
        result["cqtBins"] = int(cqt.shape[0])
        result["cqtFrames"] = int(cqt.shape[1])
        result["harmonicChroma"] = [round(float(x), 7) for x in chroma.mean(axis=1)]
        result["analyzerEngine"] = "librosa+scipy"
        result["analyzerVersion"] = librosa.__version__
    except Exception as exc:
        log.warning("Optional CQT/chroma analysis unavailable: %s", type(exc).__name__)
        result["analysisWarning"] = "cqt_chroma_unavailable"
    return result


@app.get("/metrics")
def metrics():
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)


@app.get("/healthz")
def health():
    return {
        "status": "ok" if TOKEN else "misconfigured",
        "service": "musicgen",
        "backend": "transformers",
        "model": MODEL_ID,
        "device": DEVICE,
        "deviceRequested": DEVICE_REQUESTED,
        "precision": PRECISION,
        "precisionRequested": DTYPE_REQUESTED,
        "torchVersion": torch.__version__,
        "modelLoaded": model.cache_info().currsize > 0,
        **_gpu_metadata(),
    }


@app.post("/v1/generate")
def generate(body: GenerationRequest, authorization: str | None = Header(default=None)):
    if not TOKEN or not authorization or not hmac.compare_digest(authorization, f"Bearer {TOKEN}"):
        raise HTTPException(status_code=401, detail="Unauthorized")
    duration = min(body.parameters.durationSeconds, MAX_DURATION)
    if body.mode != "instrumental":
        # MusicGen is instrumental generation; don't silently pretend it generates vocals.
        raise HTTPException(
            status_code=422,
            detail="Este backend MusicGen solo admite modo instrumental. Configura un motor vocal compatible para vocal/hybrid.",
        )
    started = time.monotonic()
    try:
        # La inferencia se serializa para que dos peticiones simultáneas no
        # dupliquen el pico de VRAM ni compitan por la misma GPU.
        with _INFERENCE_LOCK, torch.inference_mode():
            with _MODEL_LOCK:
                engine = model()
                text_processor = processor()
            if body.parameters.seed is not None:
                torch.manual_seed(body.parameters.seed)
                if DEVICE != "cpu":
                    torch.cuda.manual_seed_all(body.parameters.seed)
            inputs = text_processor(text=[body.prompt], padding=True, return_tensors="pt")
            if DEVICE != "cpu":
                inputs = {key: value.to(DEVICE) for key, value in inputs.items()}
            frame_rate = int(getattr(engine.config.audio_encoder, "frame_rate", 50) or 50)
            max_new_tokens = max(1, int(round(duration * frame_rate)))
            generation_kwargs: dict = {
                "max_new_tokens": max_new_tokens,
                "guidance_scale": float(body.parameters.guidanceScale),
                "do_sample": body.parameters.temperature > 0,
            }
            if body.parameters.temperature > 0:
                generation_kwargs["temperature"] = float(body.parameters.temperature)
            audio_values = engine.generate(**inputs, **generation_kwargs)
            waveform = audio_values[0, 0].detach().cpu().float().numpy()
            del audio_values, inputs
        sample_rate = int(getattr(engine.config.audio_encoder, "sampling_rate", 32000) or 32000)
        requested_rate = int(body.parameters.sampleRate)
        if requested_rate != sample_rate:
            import librosa

            waveform = librosa.resample(waveform, orig_sr=sample_rate, target_sr=requested_rate)
            sample_rate = requested_rate
        buffer = io.BytesIO()
        sf.write(buffer, waveform, sample_rate, format="WAV", subtype="PCM_16")
        audio = buffer.getvalue()
        spectral = analyse(waveform, sample_rate) if body.parameters.spectralAnalysis else None
        generation_total.labels(model=MODEL_ID, status="success").inc()
        generation_latency.labels(model=MODEL_ID).observe(time.monotonic() - started)
        return JSONResponse(
            {
                "taskId": body.taskId,
                "audioBase64": base64.b64encode(audio).decode("ascii"),
                "durationSeconds": round(float(waveform.shape[-1]) / sample_rate, 3),
                "sampleRate": sample_rate,
                "spectralMetadata": spectral,
                "model": MODEL_ID,
                "device": DEVICE,
                "precision": PRECISION,
            }
        )
    except HTTPException:
        raise
    except Exception as exc:
        generation_total.labels(model=MODEL_ID, status="error").inc()
        generation_latency.labels(model=MODEL_ID).observe(time.monotonic() - started)
        if DEVICE != "cpu":
            torch.cuda.empty_cache()
        log.exception("MusicGen generation failed")
        raise HTTPException(status_code=500, detail="MusicGen generation failed") from exc
