from __future__ import annotations

import os
import tempfile
from pathlib import Path

import boto3
import numpy as np
import requests
import soundfile as sf
import torch
from botocore.config import Config
from transformers import AutoProcessor, MusicgenForConditionalGeneration


def _callback(url: str, payload: dict) -> None:
    response = requests.post(url, json=payload, timeout=(5, 20))
    response.raise_for_status()


def run_generation(payload: dict) -> dict:
    callback_url = payload["callback_url"]
    try:
        model_id = os.environ.get("TAMV_SONIC_MUSICGEN_MODEL", "facebook/musicgen-small")
        device = "cuda" if torch.cuda.is_available() else "cpu"
        processor = AutoProcessor.from_pretrained(model_id, token=os.environ.get("HF_TOKEN") or None)
        model = MusicgenForConditionalGeneration.from_pretrained(model_id, token=os.environ.get("HF_TOKEN") or None).to(device)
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
        bucket = os.environ.get("S3_BUCKET", "").strip()
        if not bucket:
            raise RuntimeError("s3_storage_not_configured")
        region = os.environ.get("AWS_REGION", "us-east-1")
        endpoint = os.environ.get("S3_ENDPOINT_URL") or None
        client = boto3.client("s3", region_name=region, endpoint_url=endpoint, config=Config(signature_version="s3v4"))
        with tempfile.TemporaryDirectory(prefix="tamv-sonic-") as temp_dir:
            file_path = Path(temp_dir) / "generated.wav"
            sf.write(file_path, waveform, sample_rate, subtype="PCM_16")
            key = "tamv-sonic/" + model_id.replace("/", "_") + "/" + os.urandom(16).hex() + ".wav"
            client.upload_file(str(file_path), bucket, key, ExtraArgs={"ContentType": "audio/wav"})
        audio_url = client.generate_presigned_url("get_object", Params={"Bucket": bucket, "Key": key}, ExpiresIn=1800)
        _callback(callback_url, {"status": "completed", "audio_url": audio_url, "model": model_id, "duration": float(len(waveform) / sample_rate)})
        return {"status": "completed", "objectKey": key, "model": model_id}
    except Exception as exc:
        code = type(exc).__name__[:80]
        try:
            _callback(callback_url, {"status": "failed", "error": code})
        except Exception:
            pass
        raise
