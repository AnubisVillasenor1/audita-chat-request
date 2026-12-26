# TAMV Sonic Engine — worker de generación

Servicio independiente para generación musical asíncrona. La API Next.js llama al servicio con token interno; el worker procesa tareas desde Redis/RQ, genera clips de 5–30 segundos con Transformers/MusicGen, sube el artefacto a un bucket S3 privado y notifica el callback firmado de Play & Go.

## Componentes
- FastAPI: /health, /v1/backends y POST /v1/generate.
- Redis + RQ para cola de tareas.
- Worker: ejecutar rq worker tamv-sonic con la misma imagen y configuración.
- Storage: bucket S3 privado; se entrega una URL presignada temporal al callback.
- Motor inicial: Transformers MusicGen. AudioCraft, Stable Audio Tools, Diffusers y Magenta requieren adaptadores y pruebas independientes.

## Variables
- TAMV_SONIC_ENGINE_TOKEN: secreto aleatorio de al menos 32 caracteres, idéntico en Vercel y el servicio.
- TAMV_SONIC_CALLBACK_HOSTS: hosts exactos autorizados para callbacks HTTPS.
- REDIS_URL: Redis administrado con TLS y ACL.
- S3_BUCKET (por defecto song-audio), S3_REGION/AWS_REGION, S3_ENDPOINT (privado), S3_PUBLIC_ENDPOINT (presign accesible por la app), S3_ACCESS_KEY/S3_SECRET_KEY o AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY mediante secret manager.
- TAMV_SONIC_MUSICGEN_MODEL: opcional, por defecto facebook/musicgen-small.
- HF_TOKEN: opcional para modelos privados o límites de descarga.

## Despliegue
En el host de contenedores, copia `.env.example` a `.env` y completa secretos/servicios fuera del repositorio. Ejecuta `docker compose config` y luego `docker compose up -d --build`. Compose levanta API y worker como procesos separados con usuario no root, filesystem de solo lectura, caché persistente del modelo y puerto de API enlazado sólo a loopback. Publica el servicio detrás de un reverse proxy HTTPS que reenvíe a `127.0.0.1:8080`; no expongas el puerto directamente. Usa Redis administrado con TLS, bucket privado y un endpoint de presign accesible desde la app. Configura health checks y escalado del worker por separado. Valida memoria, cuota y tiempo de inferencia en el host de destino antes de producción.

## Límites
Este adaptador ejecuta MusicGen, no todos los motores listados en la biblioteca. No entrega stems, MIDI, voz cantada garantizada ni masterización profesional. La licencia de MusicGen puede restringir el uso comercial. La publicación productiva requiere Redis/S3/secretos y validación de staging.
