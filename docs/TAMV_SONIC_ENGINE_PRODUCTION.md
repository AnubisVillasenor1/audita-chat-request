# TAMV Sonic Engine — integración y criterio de producción

## Estado de integración
La aplicación incorpora el proveedor interno sonic. El proveedor requiere TAMV_SONIC_ENGINE_URL y TAMV_SONIC_ENGINE_TOKEN; no cambia el comportamiento por defecto salvo que MUSIC_PROVIDER=sonic o el nuevo proveedor sea el primero configurado. El servicio de inferencia está separado del runtime de Vercel y usa FastAPI + Redis/RQ + Transformers/MusicGen + S3 privado.

## Variables en la aplicación (Vercel)
- MUSIC_PROVIDER=sonic
- TAMV_SONIC_ENGINE_URL=https://<host-del-servicio>
- TAMV_SONIC_ENGINE_TOKEN=<secreto aleatorio de 32+ caracteres>
- GENERATOR_CALLBACK_SECRET=<secreto ya usado por callbacks firmados>
- APP_URL=<origen público HTTPS de la app>

No guardes valores secretos en Git, variables NEXT_PUBLIC_ ni logs. La URL del servicio debe ser HTTPS.

## Variables del worker
- TAMV_SONIC_ENGINE_TOKEN: mismo token interno.
- TAMV_SONIC_CALLBACK_HOSTS: host exacto de la app que recibe callbacks.
- REDIS_URL: Redis con TLS/ACL.
- S3_BUCKET (usa song-audio para coincidir con la app), S3_REGION/AWS_REGION, S3_ENDPOINT privado, S3_PUBLIC_ENDPOINT accesible desde Vercel, S3_ACCESS_KEY/S3_SECRET_KEY o credenciales AWS por rol/secret manager.
- TAMV_SONIC_MUSICGEN_MODEL: opcional.
- HF_TOKEN: opcional.

## Contrato
Next.js envía solicitud autenticada a POST /v1/generate. El servicio valida payload de 5–30 segundos y host de callback, y encola una tarea en Redis. El worker genera WAV, lo sube a S3 privado y notifica el callback firmado. La aplicación existente procesa el callback y persiste el resultado. La URL presignada es temporal; el pipeline de almacenamiento de la app debe copiarla a su storage definitivo antes de que expire.

## Despliegue del servicio
En el host de contenedores, copia `services/tamv-sonic-engine/.env.example` a `.env`, rellena los valores fuera del repositorio, valida `docker compose config` y ejecuta `docker compose up -d --build`. Compose levanta API y worker separados con usuario no root, filesystem de sólo lectura y caché persistente. El puerto API queda en loopback; publícalo únicamente detrás de un reverse proxy HTTPS. Configura Redis administrado con TLS y bucket S3 privado. Valida memoria, cuotas y tiempo de inferencia en el host real.

## Bloqueos para declarar READY
1. Provisionar Redis/S3 y secretos en los entornos correctos.
2. Ejecutar worker con CPU/GPU y validar memoria/tiempo real de MusicGen.
3. Ejecutar pruebas con callback firmado real en staging, incluyendo expiración/replay/fallo de almacenamiento.
4. Confirmar la migración y el almacenamiento definitivo de la app.
5. Ejecutar pnpm install --frozen-lockfile, pnpm typecheck, pnpm build, scripts de verificación y pruebas E2E.
6. Desplegar el contenedor fuera de Vercel; después conectar la URL y token en Vercel.
7. Validar logs, cuotas, derechos/licencia del modelo y rollback.

La integración de código no equivale a despliegue completado. El modelo MusicGen predeterminado no debe declararse apto para explotación comercial sin revisar su licencia.
