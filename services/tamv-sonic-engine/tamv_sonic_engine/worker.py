from __future__ import annotations

import os
import tempfile
import threading
from pathlib import Path

import boto3
import numpy as np
import requests
import soundfile as sf
import torch
from botocore.config import Config
from transformers import AutoProcessor, MusicgenForConditionalGeneration

_MODEL_LOCK = threading.Lock()
_MODEL_ID: str | None = None
_PROCESSOR = None
_MODEL = None
_DEVICE: str | None = None


def _load_model(model_id: str):
    global _MODEL_ID, _PROCESSOR, _MODEL, _DEVICE
    with _MODEL_LOCK:
        if _MODEL_ID == model_id and _PROCESSOR is not None and _MODEL is not None and _DEVICE is not None:
            return _PROCESSOR, _MODEL, _DEVICE
        device = 'cuda' if torch.cuda.is_available() else 'cpu'
        processor = AutoProcessor.from_pretrained(model_id, token=os.environ.get('HF_TOKEN') or None)
        model = MusicgenForConditionalGeneration.from_pretrained(model_id, token=os.environ.get('HF_TOKEN') or None).to(device)
        _MODEL_ID, _PROCESSOR, _MODEL, _DEVICE = model_id, processor, model, device
        return processor, model, device


def _callback(url: str, payload: dict) -> None:
    response = requests.post(url, json=payload, timeout=(5, 20))
    response.raise_for_status()


def run_generation(payload: dict) -> dict:
    callback_url = payload["callback_url"]
    task_id = payload["task_id"]
    try:
        model_id = os.environ.get("TAMV_SONIC_MUSICGEN_MODEL", "facebook/musicgen-small")
        processor, model, device = _load_model(model_id)
        inputs = processor(text=[payload["prompt"][:2000]], padding=True, return_tensors="pt")
        inputs = {key: value.to(device) if hasattr(value, "to") else value for key, value in inputs.items()}
        max_new_tokens = min(1500, max(128, int(payload["duration_seconds"] * 50)))
        with torch.inference_mode():
            audio = model.generate(**inputs, max_new_tokens=max_new_tokens, do_sample=True)
        waveform = audio[0].detach().float().cpu().numpy()
        if waveform.ndim == 2:
            waveform = waveform.T
        if waveform.ndim == 1:
            waveform = waveform[:, None]
        if not np.isfinite(waveform).all():
            raise ValueError("generated_audio_not_finite")
        encoder = getattr(model.config, "audio_encoder", None)
        sample_rate = int(getattr(encoder, "sampling_rate", 32000))
        waveform = np.clip(waveform, -1.0, 1.0)
        bucket = os.environ.get("S3_BUCKET", "song-audio").strip()
        if not bucket:
            raise RuntimeError("s3_storage_not_configured")
        region = os.environ.get("S3_REGION", os.environ.get("AWS_REGION", "us-east-1"))
        upload_endpoint = os.environ.get("S3_ENDPOINT", os.environ.get("AWS_ENDPOINT_URL_S3")) or None
        public_endpoint = os.environ.get("S3_PUBLIC_ENDPOINT") or upload_endpoint
        access_key = os.environ.get("S3_ACCESS_KEY") or os.environ.get("AWS_ACCESS_KEY_ID")
        secret_key = os.environ.get("S3_SECRET_KEY") or os.environ.get("AWS_SECRET_ACCESS_KEY")
        credentials = {"aws_access_key_id": access_key, "aws_secret_access_key": secret_key} if access_key and secret_key else {}
        client = boto3.client("s3", region_name=region, endpoint_url=upload_endpoint, config=Config(signature_version="s3v4", s3={"addressing_style": "path"}), **credentials)
        presign_client = boto3.client("s3", region_name=region, endpoint_url=public_endpoint, config=Config(signature_version="s3v4", s3={"addressing_style": "path"}), **credentials)
        with tempfile.TemporaryDirectory(prefix="tamv-sonic-") as temp_dir:
            file_path = Path(temp_dir) / "generated.wav"
            sf.write(file_path, waveform, sample_rate, subtype="PCM_16")
            key = "tamv-sonic/" + model_id.replace("/", "_") + "/" + os.urandom(16).hex() + ".wav"
            client.upload_file(str(file_path), bucket, key, ExtraArgs={"ContentType": "audio/wav"})
        audio_url = presign_client.generate_presigned_url("get_object", Params={"Bucket": bucket, "Key": key}, ExpiresIn=1800)
        _callback(callback_url, {"taskId": task_id, "status": "completed", "audio_url": audio_url, "model": model_id, "duration": float(len(waveform) / sample_rate)})
        # The app copies the signed object into the user-scoped private library before returning 200.
        try:
            client.delete_object(Bucket=bucket, Key=key)
        except Exception:
            pass  # A bucket lifecycle rule must remove orphaned temporary objects.
        return {"status": "completed", "model": model_id}
    except Exception as exc:
        code = type(exc).__name__[:80]
        try:
            _callback(callback_url, {"taskId": task_id, "status": "failed", "error": code})
        except Exception:
            pass
        raise
