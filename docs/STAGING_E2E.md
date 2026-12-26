# Fase de capacidades conectadas · ejecución del runbook de staging

El runbook se ejecutó el **26/12/2026** en el workspace con servicios reales
equivalentes a staging: Neon Postgres, almacenamiento S3 privado (Neon), Redis,
`gateway-worker` (BullMQ), MusicGen real (`facebook/musicgen-small` en CPU),
separación Demucs real (`htdemucs` en CPU) y AudioCore. No hay Docker dentro del
workspace: cada servicio corrió como proceso nativo con las mismas variables de
`ops/audio-core/docker-compose.yml`.

## Qué se verificó en local (26/12/2026)

| Comprobación | Resultado |
|---|---|
| `pnpm install --frozen-lockfile` | OK, lockfile íntegro |
| `pnpm typecheck` | OK |
| `pnpm build` | OK |
| `node --test scripts/test-wav-dsp.mjs` | 8/8 |
| `node --test scripts/test-rate-limit.mjs` | 15/15 |
| `node --test scripts/test-callback-signature.mjs` | 7/7 |
| `node --test scripts/test-audio-file-signature.mjs` | 6/6 |
| `node scripts/verify-capabilities.mjs` | 12/12 |
| `node scripts/verify-stems.mjs` | 15/15 |
| `node scripts/verify-music-persistence.mjs` | 14/14 |
| `node scripts/verify-callback-security.mjs` | 13/13 |
| `node scripts/verify-auth-isolation.mjs` | 15/15 |
| `node scripts/verify-entitlement-lifecycle.mjs` | 15/15 |
| `node scripts/smoke-preview.mjs` | 49/49 |
| `node scripts/staging-e2e.mjs` (dos cuentas reales + servicios reales) | **45/45** |
| Worker MusicGen con `SIGKILL` a mitad del trabajo | BullMQ detecta el job estancado y lo reintenta: `completed` 81 s después del reinicio, `quota_refunded=false`, cupo consumido una sola vez |
| Navegador (1034×640, oscuro): generar en MusicGen, guardar en biblioteca, separar en stems | OK; video QA en el chat |

### Servicios conectados en la ejecución

| Servicio | Puerto local | Notas |
|---|---|---|
| Redis 7.2 | 6379 | Cola BullMQ `tamv-audio-generation` |
| AudioCore (`services/audiocore/service.py`) | 8000 | Análisis espectral NumPy con token Bearer |
| MusicGen (`services/audiocore/musicgen_service.py`) | 8001 | `facebook/musicgen-small` vía `transformers` (mismos pesos, sin la dependencia audiocraft/xformers) |
| gateway-worker (`services/gateway-worker/src/server.mjs`) | 8080 | Escribe `<userId>/generation/<taskId>.wav` en el bucket `song-audio` |
| Stems (`services/stems/service.py`) | 8090 | Demucs `htdemucs` (MIT); 4 stems WAV 44.1 kHz |

Tiempos medidos en CPU de 4 núcleos: MusicGen-small **24 s** para 5 s de audio
(ya cargado el modelo); Demucs **4.8 s** para un WAV de 2 s y **3.7 s** para 5 s.

### Cambios de esta pasada que deben desplegarse

- `supabase/migrations/20261226090000_music_capability_persistence.sql` (ya estaba en la fase anterior).
- **Nueva** `supabase/migrations/20261226120000_worker_engine.sql`: amplía el CHECK
  de `songs.engine` para admitir `worker` (canciones guardadas desde la cola MusicGen).
- Servicio nuevo `services/stems/` (Demucs, MIT) con token interno obligatorio.
- `services/gateway-worker`: escribe el WAV en `<userId>/generation/<taskId>.wav`
  (misma convención que la app) y guarda `model`/`device` en `spectral_metadata`.
  El bucket del worker debe ser el mismo que el de la app (`song-audio`).
- `services/audiocore/musicgen_service.py`: backend `transformers`; contrato HTTP
  `/v1/generate` sin cambios.
- App: `POST /api/songs/[songId]/stems`, `POST /api/generation/[taskId]/save`,
  `lib/stems.ts`, UI en biblioteca y estudio, políticas `songs.stems` (6/min) y
  `generation.save` (20/min).
- `ops/audio-core/docker-compose.yml`: servicio `stems` y `DATABASE_URL` en el worker.

## Orden de despliegue en staging real

1. Aplicar en la base de staging (en este orden si la base es nueva):
   - `20261112100000_musicgen_queue.sql`
   - `20261226090000_music_capability_persistence.sql`
   - `20261226120000_worker_engine.sql`
2. Configurar en el despliegue Next.js de staging:
   - `GENERATOR_CALLBACK_SECRET`, `NEXT_PUBLIC_APP_URL` (HTTPS público)
   - `AUDIO_QUEUE_GATEWAY_URL`, `GATEWAY_INTERNAL_TOKEN`
   - `STEM_SEPARATION_URL`, `STEM_SEPARATION_TOKEN`
   - `TAMV_AUDIO_CORE_URL`, `TAMV_AUDIO_CORE_TOKEN` (opcional, análisis remoto)
3. Configurar en el host de servicios (`ops/audio-core/.env`):
   - `DATABASE_URL` (misma base que la app), `REDIS_URL`, `GATEWAY_INTERNAL_TOKEN`
   - `AUDIOCORE_INTERNAL_TOKEN`, `STEMS_INTERNAL_TOKEN` (= `STEM_SEPARATION_TOKEN`)
   - `S3_*` con `S3_BUCKET=song-audio` y `S3_PUBLIC_ENDPOINT` HTTPS
4. `docker compose --profile bootstrap --env-file .env -f docker-compose.yml run --rm minio-bootstrap`
   y después `docker compose --env-file .env -f docker-compose.yml up --build -d`.
5. Desplegar la app y comprobar que `GET /api/capabilities` y `GET /api/health`
   declaran listos `musicgenQueue`, `remoteAudioCore` y `stemSeparation`; si falta
   algo, el control correspondiente permanece desactivado con el motivo exacto.
6. Ejecutar el E2E contra staging (mismas variables que el entorno de staging):

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
BASE_URL=https://<staging> node scripts/smoke-preview.mjs
BASE_URL=https://<staging> node scripts/staging-e2e.mjs
```

> `scripts/staging-e2e.mjs` crea dos cuentas de prueba, ejecuta el flujo completo
> y borra sus filas/objetos al terminar (`KEEP_DATA=1` para conservarlos). Usa
> `RUN_MUSICGEN=0` si el staging no tiene worker.

### Casos del E2E con dos cuentas

| Caso | Esperado | Estado local |
|---|---|---|
| Cuenta A crea canción local, sube WAV y edita una versión | 201, versión 2 enlazada al original; derechos en `rights_records` | PASS |
| Cuenta B pide `GET /api/songs/{id}/artifacts`, `POST` de edición, descarga del artefacto o stems de A | 404 en los cuatro casos | PASS |
| Cuenta A genera con el worker MusicGen | Tarea `completed`; objeto en `<userId>/generation/<taskId>.wav`; hash SHA-256 y metadatos espectrales | PASS |
| Misma `Idempotency-Key` repetida | 202 con el mismo `taskId`, sin duplicar tarea | PASS |
| `POST /api/generation/{taskId}/save` | 201: canción `engine='worker'`, artefacto original v1, derechos con uso comercial restringido | PASS |
| Repetir el guardado | 200 `reused: true` con el mismo `songId` | PASS |
| Descarga del audio del worker | 302 a URL firmada; bytes = `byte_size` y SHA-256 del registro | PASS |
| Cuenta B consulta tarea, audio o canción guardada de A | 404 | PASS |
| Separar en stems la versión editada | 201 con 4 stems `kind='stem'` (Voces, Batería, Bajo, Otros), padre = versión 2 | PASS |
| Repetir stems de la misma versión | 200 `reused: true`, sin reprocesar | PASS |
| Editar después de separar | Toma la última versión WAV no-stem como padre (v2), no un stem | PASS |
| Stems sobre el audio guardado de MusicGen | 201 con 4 stems | PASS |
| Descarga de un stem | 302 firmado; SHA-256 coincide con `content_hash` | PASS |
| Derechos de Demucs | `provider='demucs'`, `source='worker'`, uso comercial `allowed`, licencia MIT | PASS |
| Análisis remoto `POST /api/music/analyze` | 200 con `chroma[12]`, `key`, `contrast`, `engine='numpy'` (AudioCore real) | PASS |
| Agotar el cupo diario local | 402 `quota_exceeded` | PASS |
| Reiniciar (SIGKILL) el worker a mitad del trabajo | BullMQ reintenta el job estancado, termina `completed`; `quota_refunded=false`; cupo único | PASS local |
| Generar en la instancia 1 y consultar en la instancia 2 | Mismo estado (tareas en Postgres, sin memoria local) | Cubierto por diseño y E2E; pendiente de repetir con dos instancias reales en staging |
| Callback con `taskId` ajeno / firma alterada / replay / error con devolución única / reintento / cupo 402 del proveedor | Según `docs/STAGING_E2E.md` fase anterior (19/19 con motor falso local) | PASS en la fase anterior; repetir con proveedor real en staging |
| Descarga del audio del proveedor | Archivado en bucket privado (`storage_path`) | PASS con URL pública local en la fase anterior |

## Pendiente fuera de este workspace

- **Staging real**: desplegar la app a un entorno distinto de producción y los
  servicios (`gateway-worker`, `stems`, `musicgen`, MinIO/Redis) en un host
  privado alcanzable por HTTPS desde Vercel. Aquí se usó `127.0.0.1` y una sola
  instancia de la app.
- **Dos instancias simultáneas** de Next.js sobre el mismo Postgres para el caso
  de lectura cruzada y callback multi-instancia.
- **Proveedores de pago reales** (Replicate/fal/Suno): sus callbacks nativos y
  firmas de webhook no se validaron contra sus servicios.
- **GPU**: los tiempos de CPU son válidos para pruebas; producción con audio de
  15–30 s necesita GPU. El soporte GPU está implementado (imagen CUDA con
  `docker-compose.gpu.yml`, `MUSICGEN_DEVICE`/`MUSICGEN_DTYPE`, inferencia
  serializada y diagnóstico en `/healthz`), pero falta verificarlo en un host
  real con NVIDIA; allí aún no se han medido tiempos.
- **Rate limit distribuido**: aquí se usó el limitador en memoria de desarrollo;
  producción exige `KV_REST_API_URL`/`KV_REST_API_TOKEN`.

## Límites conocidos

- **Stems**: requieren `STEM_SEPARATION_URL` + `STEM_SEPARATION_TOKEN` apuntando
  a `services/stems` (Demucs `htdemucs`, MIT). Solo acepta WAV, ≤ 25 MB y ≤ 120 s
  (`STEMS_MAX_DURATION_SECONDS`); la inferencia se serializa. Los stems son WAV
  44.1 kHz estéreo PCM16 y heredan la licencia del audio de entrada. Sin el
  servicio, `/api/capabilities` marca `stemSeparation.available=false` y el botón
  queda desactivado con el motivo. El fetch del servicio en producción exige HTTPS
  y host público.
- **MusicGen en cola**: solo instrumental (`facebook/musicgen-small`,
  CC-BY-NC-4.0 → uso comercial restringido). El worker y MusicGen corren fuera de
  Vercel; el bucket del worker debe coincidir con `song-audio` para guardar en la
  biblioteca. En CPU, 5 s de audio tardan ~24 s; 30 s pueden superar varios minutos.
- **Edición en servidor**: sólo WAV PCM16 (recorte, ganancia, normalización,
  fundidos). Los stems son WAV y se pueden editar como cualquier versión.
- **Firma de proveedores**: la integración usa URL firmada + ticket de un solo uso
  + HMAC de cuerpo para el motor local. No se valida la firma nativa de
  Replicate/fal porque no se pudo probar contra sus servicios reales.
- **Análisis remoto**: `TAMV_AUDIO_CORE_URL` sigue siendo opcional; sin él el
  análisis es el del navegador (FFT).
- **Rights**: el registro guarda hechos de procedencia y licencias por defecto
  (MusicGen de Meta como no comercial; Demucs como MIT). No es asesoría legal ni
  sustituye revisar los términos vigentes.
