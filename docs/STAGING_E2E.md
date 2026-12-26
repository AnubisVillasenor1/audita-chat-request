# Fase de capacidades conectadas · validación y staging

Esta fase conecta lo que ya existía (motor local, proveedores, cola MusicGen, AudioCore) con
persistencia real, artefactos, derechos y controles honestos en el estudio. No crea un segundo
motor musical.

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
| `node scripts/verify-music-persistence.mjs` | 14/14 |
| `node scripts/verify-callback-security.mjs` | 13/13 |
| `node scripts/verify-auth-isolation.mjs` | 15/15 |
| `node scripts/verify-entitlement-lifecycle.mjs` | 15/15 |
| `node scripts/smoke-preview.mjs` | 47/47 |
| Flujo autenticado real (Neon + almacenamiento privado) | generar local → subir WAV → original v1 + derechos → editar a v2 → descarga firmada 302 → límites 400/401 |
| Flujo de proveedor con motor falso local sobre build de producción | 19/19: tarea persistida, callback firmado con ticket, `taskId` ajeno rechazado sin consumir ticket, replay, firma manipulada/sin firma 401, derechos, fallo con devolución única, reintento con intento 2, cupo 402 |
| Navegador (1280×900 y 390×844) | panel de capacidades, botón «Con voces» desactivado con motivo, biblioteca con derechos y creación de versión desde la UI |

La migración `supabase/migrations/20261226090000_music_capability_persistence.sql` ya se aplicó en
la base de desarrollo (Neon). Es aditiva e idempotente.

## Pendiente antes de desplegar: staging real

No hay acceso a un entorno de staging desde este workspace. Lo siguiente **no** está verificado y
debe ejecutarse en staging antes de publicar:

### 1. Orden de despliegue

1. Aplicar `20261226090000_music_capability_persistence.sql` (crea `music_tasks`, `audio_artifacts`,
   `rights_records` y `songs.quota_refunded_at`). El código nuevo falla cerrado si faltan.
2. Configurar en el entorno de staging las variables del proveedor elegido y
   `GENERATOR_CALLBACK_SECRET` + `NEXT_PUBLIC_APP_URL` (HTTPS público).
3. Desplegar la app. `GET /api/capabilities` y `GET /api/health` deben declarar
   `configuredMusicProvider` listo; si no, el botón «Con voces» permanece desactivado.

### 2. Comandos

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
BASE_URL=https://<staging> node scripts/smoke-preview.mjs
```

### 3. E2E con dos cuentas en staging

| Caso | Esperado |
|---|---|
| Cuenta A crea canción local, sube WAV y edita una versión | 201, versión 2 enlazada al original; derechos en `rights_records` |
| Cuenta B pide `GET /api/songs/{id}/artifacts`, `POST` de edición o descarga del artefacto de A | 404 en los tres casos |
| Cuenta A genera con proveedor configurado | Callback firmado con `songId`, `sig`, `exp`, `nonce`; ticket consumido una vez |
| Repetir el mismo callback | 200 `duplicate: true` sin reaplicar |
| Callback con `taskId` de otra tarea | 401 `task_mismatch`; el ticket no se consume |
| Firma alterada o cuerpo sin HMAC | 401 |
| El proveedor responde error | Canción en `error`, cupo devuelto una sola vez (`songs.quota_refunded_at`) |
| `POST /api/task/{taskId}/retry` | Nuevo intento en `music_tasks` (máx. 3), cupo reservado de nuevo |
| Agotar el cupo diario del plan | 402 `quota_exceeded` |
| Generar en la instancia 1 y consultar en la instancia 2 | Mismo estado (tareas en Postgres, sin memoria local) |
| Callback recibido por una instancia distinta de la que creó la canción | Se aplica igual |
| Descarga del audio del proveedor | Se archiva en el bucket privado (`storage_path`), no depende de la URL temporal; requiere que la URL sea HTTPS pública (la prueba local usó `localhost` y por diseño no se archivó) |
| MusicGen en cola: reiniciar el worker a mitad del trabajo | BullMQ reintenta; estado y `quota_refunded` coherentes en `audio_generation_tasks` |

### 4. Límites conocidos de esta fase

- **Stems**: no hay servicio de separación integrado. El modelo `audio_artifacts` admite `kind='stem'`
  y el inventario lo declara «No disponible»; no se debe prometer en UI hasta conectar un servicio.
- **Edición en servidor**: sólo WAV PCM16 (recorte, ganancia, normalización, fundidos). MP3/OGG de
  proveedores se descargan para editar en un DAW; el inventario lo refleja por formato.
- **Firma de proveedores**: la integración usa URL firmada + ticket de un solo uso + HMAC de cuerpo
  para el motor local. No se valida la firma nativa de Replicate/fal porque no se pudo probar contra
  sus servicios reales; si se activa, debe hacerse con sus secretos de webhook y pruebas de staging.
- **Análisis remoto**: `TAMV_AUDIO_CORE_URL` sigue siendo opcional; sin él el análisis es el del
  navegador (FFT).
- **Rights**: el registro guarda hechos de procedencia y licencias por defecto (p. ej. MusicGen de
  Meta como no comercial). No es asesoría legal ni sustituye revisar los términos vigentes.
