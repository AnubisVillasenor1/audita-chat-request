/**
 * Contratos de la separación en stems (Demucs, MIT) y del guardado en
 * biblioteca de audios del worker MusicGen.
 *
 * Son comprobaciones estáticas: verifican que el servicio privado falla
 * cerrado sin token, que la app exige sesión/propiedad/cuota antes de llamar
 * al servicio, que los stems se guardan como artefactos privados y que el
 * worker escribe el WAV con la misma convención de ruta que la app.
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const files = Object.fromEntries(
  await Promise.all(
    Object.entries({
      capabilities: 'lib/music/capabilities.ts',
      stemsClient: 'lib/stems.ts',
      stemsRoute: 'app/api/songs/[songId]/stems/route.ts',
      artifactsRoute: 'app/api/songs/[songId]/artifacts/route.ts',
      artifactsLib: 'lib/audio/artifacts.ts',
      rights: 'lib/rights.ts',
      rateLimit: 'lib/rate-limit-engine.mjs',
      saveRoute: 'app/api/generation/[taskId]/save/route.ts',
      worker: 'services/gateway-worker/src/server.mjs',
      stemsService: 'services/stems/service.py',
      stemsDockerfile: 'services/stems/Dockerfile',
      stemsRequirements: 'services/stems/requirements.txt',
      songVersions: 'components/account/song-versions.tsx',
      queueStudio: 'components/musicgen-queue-studio.tsx',
      envExample: '.env.example',
      workerEngineMigration: 'supabase/migrations/20261226120000_worker_engine.sql',
    }).map(async ([key, path]) => [key, await readFile(new URL('../' + path, import.meta.url), 'utf8')]),
  ),
)

const checks = [
  [
    'el servicio de stems exige token interno y falla cerrado sin él',
    files.stemsService.includes('hmac.compare_digest(authorization, f"Bearer {TOKEN}")') &&
      files.stemsService.includes('if not TOKEN or not authorization') &&
      files.stemsService.includes('"status": "ok" if TOKEN and get_model is not None else "misconfigured"'),
  ],
  [
    'el servicio valida tamaño, cabecera WAV y duración máxima',
    files.stemsService.includes('_read_bounded(request, MAX_BODY_BYTES)') &&
      files.stemsService.includes('audio_bytes[:4] != b"RIFF"') &&
      files.stemsService.includes('MAX_DURATION_SECONDS') &&
      files.stemsService.includes('sf.info(io.BytesIO(audio_bytes))'),
  ],
  [
    'el servicio usa Demucs serializado y declara su licencia MIT',
    files.stemsService.includes('from demucs.pretrained import get_model') &&
      files.stemsService.includes('with _INFERENCE_LOCK, torch.inference_mode():') &&
      files.stemsService.includes('MIT (Demucs') &&
      files.stemsRequirements.includes('demucs==4.0.1') &&
      files.stemsDockerfile.includes('torch==2.2.2'),
  ],
  [
    'el inventario sólo declara stems si el servicio está configurado',
    files.capabilities.includes('export function getStemServiceConfig') &&
      files.capabilities.includes("env.STEM_SEPARATION_URL") &&
      files.capabilities.includes("env.STEM_SEPARATION_TOKEN") &&
      files.capabilities.includes('available: stems.configured') &&
      files.capabilities.includes("'separate-4-stems'"),
  ],
  [
    'el cliente valida el contrato de respuesta antes de guardar nada',
    files.stemsClient.includes('export function parseStemServiceResponse') &&
      files.stemsClient.includes("payload.provider !== 'demucs'") &&
      files.stemsClient.includes('authorization: `Bearer ${config.token}`') &&
      files.stemsClient.includes('AbortSignal.timeout(STEM_SERVICE_TIMEOUT_MS)') &&
      files.stemsClient.includes('isProductionEnv() && (base.protocol !== \'https:\' || isLoopbackHost(base.hostname))'),
  ],
  [
    'la ruta de stems exige sesión, cuota y propiedad de la canción',
    files.stemsRoute.includes('getRequestUser(request)') &&
      files.stemsRoute.includes("'songs.stems'") &&
      files.stemsRoute.includes('getEditableSong(user.id, songId)') &&
      files.stemsRoute.includes('getPrivateAudio(user.id, source.storagePath)') &&
      files.stemsRoute.includes('stem_service_not_configured'),
  ],
  [
    'los stems se guardan como objetos privados y artefactos kind=stem',
    files.stemsRoute.includes('`${user.id}/artifacts/${songId}/stems/${randomUUID()}.wav`') &&
      files.stemsRoute.includes("kind: 'stem' as const") &&
      files.stemsRoute.includes('createDerivedArtifacts') &&
      files.artifactsLib.includes('export async function createDerivedArtifacts') &&
      files.artifactsLib.includes('ne(audioArtifacts.kind, \'stem\')'),
  ],
  [
    'la procedencia registra Demucs como MIT y uso comercial permitido',
    files.rights.includes('provider === \'demucs\'') &&
      files.rights.includes('Demucs (separación de fuentes) — MIT') &&
      files.rights.includes("commercialUse: 'allowed'") &&
      files.stemsRoute.includes('recordGenerationRights') &&
      files.stemsRoute.includes("provider: 'demucs'"),
  ],
  [
    'la ruta de artefactos publica si los stems están disponibles',
    files.artifactsRoute.includes('getStemServiceConfig()') &&
      files.artifactsRoute.includes('stems: {') &&
      files.artifactsRoute.includes('available: stemService.configured && storageConfigured()'),
  ],
  [
    'el worker MusicGen escribe en la convención de ruta de la app',
    files.worker.includes('const objectKey = `${userId}/generation/${taskId}.wav`') &&
      files.worker.includes("regex(/^[A-Za-z0-9._:@-]+$/)") &&
      files.worker.includes('model: generated.model ?? null'),
  ],
  [
    'guardar en biblioteca verifica tarea propia, cuota y crea artefacto y derechos del worker',
    files.saveRoute.includes('getRequestUser(request)') &&
      files.saveRoute.includes("'generation.save'") &&
      files.saveRoute.includes('eq(audioGenerationTasks.userId, user.id)') &&
      files.saveRoute.includes("task.status !== 'completed'") &&
      files.saveRoute.includes('ensureOriginalArtifact') &&
      files.saveRoute.includes("provider: 'worker'") &&
      files.saveRoute.includes('signPrivateAudio(user.id, storagePath, 3600)'),
  ],
  [
    'la cuota incluye límites para stems y guardado',
    files.rateLimit.includes("'songs.stems': Object.freeze({ limit: 6") &&
      files.rateLimit.includes("'generation.save': Object.freeze({ limit: 20"),
  ],
  [
    'la migración habilita songs.engine = worker de forma idempotente',
    files.workerEngineMigration.includes('drop constraint if exists songs_engine_check') &&
      files.workerEngineMigration.includes("'worker'::text"),
  ],
  [
    'la biblioteca ofrece separar stems y el estudio guardar el audio del worker',
    files.songVersions.includes('`/api/songs/${songId}/stems`') &&
      files.songVersions.includes('Separar en stems (Demucs)') &&
      files.songVersions.includes('disabled={stemsDisabled}') &&
      files.queueStudio.includes('`/api/generation/${task.taskId}/save`') &&
      files.queueStudio.includes('Guardar en biblioteca'),
  ],
  [
    'la plantilla de entorno documenta el servicio de stems',
    files.envExample.includes('STEM_SEPARATION_URL=') &&
      files.envExample.includes('STEM_SEPARATION_TOKEN=') &&
      files.envExample.includes('STEMS_INTERNAL_TOKEN='),
  ],
]

let failures = 0
for (const [label, passed] of checks) {
  console.log((passed ? 'PASS ' : 'FAIL ') + label)
  if (!passed) failures += 1
}

assert.equal(failures, 0, failures + ' stem contract checks failed')
console.log('Stem contract checks passed: ' + checks.length + '/' + checks.length)
