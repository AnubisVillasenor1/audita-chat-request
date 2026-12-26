# Demucs (MIT) separa una mezcla en stems. Servicio privado: nunca publicar el puerto.
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 TORCH_HOME=/models/torch
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libsndfile1 ffmpeg && rm -rf /var/lib/apt/lists/*
RUN pip install --upgrade pip \
    && pip install --index-url https://download.pytorch.org/whl/cpu torch==2.2.2 torchaudio==2.2.2 \
    && pip install -r requirements.txt
COPY service.py ./service.py
RUN useradd --system --uid 10001 stems && mkdir -p /models && chown -R stems:stems /app /models
USER stems
EXPOSE 8090
CMD ["uvicorn", "service:app", "--host", "0.0.0.0", "--port", "8090"]
