# TAMV Stems — separación de fuentes con Demucs

Servicio HTTP privado que separa un WAV en stems (voces, batería, bajo y otros)
usando [Demucs](https://github.com/facebookresearch/demucs) de Meta, publicado
bajo licencia MIT. No corre dentro de Vercel: Next.js lo llama por la red
privada con `STEM_SEPARATION_URL` y `STEM_SEPARATION_TOKEN`.

## Contrato

- `GET /healthz` → estado, modelo, dispositivo y límites. Nunca expone secretos.
- `POST /v1/separate` con `Authorization: Bearer <STEMS_INTERNAL_TOKEN>` y JSON:
  ```json
  { "taskId": "opcional", "filename": "cancion.wav", "audioBase64": "<WAV PCM/float en base64>" }
  ```
  Devuelve los stems en WAV PCM16 a 44.1 kHz con `audioBase64`, hash SHA-256,
  duración, tamaño y niveles (`rmsDb`, `peakDb`).
- `GET /metrics` → métricas Prometheus del proceso.

Límites: cuerpo ≤ 36 MB, audio ≤ 25 MB y duración ≤ `STEMS_MAX_DURATION_SECONDS`
(120 s por defecto). Sólo acepta WAV con cabecera RIFF/WAVE comprobada. Sin
`STEMS_INTERNAL_TOKEN` el servicio queda en estado `misconfigured` y rechaza
todas las peticiones.

## Ejecutar en local

```bash
python3.12 -m venv .venv
. .venv/bin/activate
pip install --index-url https://download.pytorch.org/whl/cpu torch==2.2.2 torchaudio==2.2.2
pip install -r requirements.txt
export STEMS_INTERNAL_TOKEN="$(openssl rand -hex 32)"
uvicorn service:app --host 127.0.0.1 --port 8090
```

La primera separación descarga los pesos de `htdemucs` en `TORCH_HOME`. En CPU
el proceso tarda decenas de segundos según la duración; el servicio serializa
la inferencia para no agotar la memoria.

## Variables

| Variable | Uso |
|---|---|
| `STEMS_INTERNAL_TOKEN` | Token interno obligatorio (comparación en tiempo constante). |
| `STEMS_MODEL` | `htdemucs` por defecto. |
| `STEMS_DEVICE` | `cpu` o `cuda`; por defecto autodetecta. |
| `STEMS_MAX_DURATION_SECONDS` | Duración máxima a separar (120). |
| `STEMS_MAX_AUDIO_BYTES` | Tamaño máximo del WAV (25 MB). |
| `STEMS_MAX_BODY_BYTES` | Tamaño máximo del cuerpo JSON (36 MB). |

Docker: `docker build -f services/stems/Dockerfile services/stems`.
