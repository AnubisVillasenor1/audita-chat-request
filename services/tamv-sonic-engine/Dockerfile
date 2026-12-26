FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 HF_HOME=/home/app/.cache/huggingface
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libsndfile1 ca-certificates && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 --shell /usr/sbin/nologin app \
 && mkdir -p /home/app/.cache/huggingface /tmp \
 && chown -R app:app /home/app /tmp
COPY pyproject.toml ./
COPY tamv_sonic_engine ./tamv_sonic_engine
RUN pip install --upgrade pip setuptools wheel \
 && pip install . \
 && pip install "torch>=2.4" "transformers>=4.45,<5" "accelerate>=1,<2" \
 && chown -R app:app /app /home/app/.cache
USER app
EXPOSE 8080
CMD ["uvicorn", "tamv_sonic_engine.main:app", "--host", "0.0.0.0", "--port", "8080"]
