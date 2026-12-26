/**
 * Contratos estáticos de persistencia, artefactos, derechos y reintentos.
 *
 * No sustituye una prueba con base real y proveedor: comprueba que el código
 * mantiene las propiedades que hacen posible esa prueba (sin estado en memoria,
 * propiedad filtrada por usuario, devolución idempotente, tickets de un solo uso).
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const paths = {
  taskStore: 'lib/music/task-store.ts',
  migration: 'supabase/migrations/20261226090000_music_capability_persistence.sql',
  schema: 'lib/db/schema.ts',
  generate: 'app/api/generate/route.ts',
  unifiedCallback: 'app/api/callback/route.ts',
  sunoCallback: 'app/api/generate/callback/route.ts',
  retry: 'app/api/task/[taskId]/retry/route.ts',
  quota: 'lib/generation-quota.ts',
  settlement: 'lib/music/settlement.ts',
  ingest: 'lib/music/audio-ingest.ts',
  artifactsRoute: 'app/api/songs/[songId]/artifacts/route.ts',
  artifactAudio: 'app/api/artifacts/[artifactId]/audio/route.ts',
  rightsRoute: 'app/api/songs/[songId]/rights/route.ts',
  rights: 'lib/rights.ts',
  songs: 'app/api/songs/route.ts',
  complete: 'app/api/songs/complete/route.ts',
  artifacts: 'lib/audio/artifacts.ts',
  library: 'components/account/library-panel.tsx',
  versions: 'components/account/song-versions.tsx',
}

const files = Object.fromEntries(
  await Promise.all(
    Object.entries(paths).map(async ([key, path]) => [key, await readFile(new URL('../' + path, import.meta.url), 'utf8')]),
  ),
)

const checks = [
  [
    'el almacén de tareas ya no usa un Map en memoria',
    !/new Map</.test(files.taskStore) &&
      files.taskStore.includes('musicTasks') &&
      files.taskStore.includes('.insert(musicTasks)') &&
      files.taskStore.includes('.update(musicTasks)') &&
      files.taskStore.includes('onConflictDoNothing'),
  ],
  [
    'la migración crea tareas, artefactos, derechos y marca de reembolso',
    ['music_tasks', 'audio_artifacts', 'rights_records'].every((table) => files.migration.includes(`create table if not exists public.${table}`)) &&
      files.migration.includes('quota_refunded_at timestamptz') &&
      files.migration.includes('quota_refunded_at') &&
      files.migration.includes('unique (song_id, version)') &&
      files.migration.includes('enable row level security'),
  ],
  [
    'Drizzle declara las tres tablas nuevas y la marca de reembolso',
    ['musicTasks', 'audioArtifacts', 'rightsRecords'].every((name) => files.schema.includes(`export const ${name} = pgTable`)) &&
      files.schema.includes('quotaRefundedAt'),
  ],
  [
    'la generación persiste la tarea y su canción antes de responder',
    files.generate.includes('await createTask({') &&
      files.generate.includes('songId,') &&
      files.generate.includes('userId: user.id') &&
      files.generate.includes("await setTaskStatus(result.taskId, 'completed'"),
  ],
  [
    'los callbacks resuelven tareas por canción aunque el proveedor no reenvíe el id',
    files.unifiedCallback.includes('settleTasksForSong(song.id') &&
      files.sunoCallback.includes('settleTasksForSong(song.id'),
  ],
  [
    'todo callback con query exige ticket de un solo uso y coincide con la tarea',
    files.generate.includes('if (needsCallback) {') &&
      /needsCallback\) \{[\s\S]*?generationCallbackTickets\)\.values/.test(files.generate) &&
      files.unifiedCallback.includes("outcome: 'task_mismatch'") &&
      files.unifiedCallback.includes('song.providerTaskId !== taskId.slice(0, 120)'),
  ],
  [
    'el audio del proveedor se archiva en almacenamiento privado con URL validada',
    files.settlement.includes('ingestRemoteAudio') &&
      files.settlement.includes('ensureOriginalArtifact') &&
      files.ingest.includes('assertPublicAudioUrl') &&
      files.ingest.includes('redirect: \'manual\'') &&
      files.ingest.includes('detectAudioContainer') &&
      files.ingest.includes('storePrivateAudio'),
  ],
  [
    'la procedencia se registra en uploads locales y resultados de proveedor',
    files.complete.includes('recordStoredOriginal') &&
      files.settlement.includes('recordGenerationRights') &&
      files.rights.includes('licenseName') &&
      files.rights.includes('commercialUse') &&
      files.rights.includes('consentStatus'),
  ],
  [
    'la devolución de cupo es idempotente por intento y se aplica en error',
    files.quota.includes('refundGenerationQuotaOnce') &&
      files.quota.includes('quota_refunded_at IS NULL') &&
      files.unifiedCallback.includes('refundFailedGenerationOnce') &&
      files.sunoCallback.includes('refundFailedGenerationOnce') &&
      files.generate.includes('refundGenerationQuotaOnce(songId'),
  ],
  [
    'el reintento verifica dueño, cupo, límite de intentos y firma nueva',
    files.retry.includes('eq(songs.userId, user.id)') &&
      files.retry.includes("code: 'retry_limit_reached'") &&
      files.retry.includes('reserveGenerationQuota(user.id') &&
      files.retry.includes('signCallbackUrl(songId)') &&
      files.retry.includes("'task.retry'") &&
      files.retry.includes('quotaRefundedAt: null'),
  ],
  [
    'la edición WAV valida propiedad, formato, tamaño y crea versión nueva',
    files.artifactsRoute.includes('getEditableSong(user.id, songId)') &&
      files.artifactsRoute.includes('getArtifactForUser(user.id, parentArtifactId)') &&
      files.artifactsRoute.includes('applyWavOperations(') &&
      files.artifactsRoute.includes("'songs.edit'") &&
      files.artifactsRoute.includes('createDerivedArtifact') &&
      files.artifacts.includes('parentArtifactId') &&
      files.artifacts.includes('coalesce(max(${audioArtifacts.version}), 0) + 1'),
  ],
  [
    'la descarga de una versión exige sesión y propiedad',
    files.artifactAudio.includes('getRequestUser(request)') &&
      files.artifactAudio.includes('getArtifactForUser(user.id, artifactId)') &&
      files.artifactAudio.includes('signPrivateAudio(user.id, artifact.storagePath'),
  ],
  [
    'la biblioteca expone derechos y versiones, y permite reintentar',
    files.songs.includes('getRightsForSongs') &&
      files.songs.includes('listArtifactStoragePaths') &&
      files.library.includes('SongVersions') &&
      files.library.includes('retrySong') &&
      files.versions.includes('/artifacts') &&
      files.versions.includes('normalize') &&
      files.versions.includes('commercialUse'),
  ],
  [
    'borrar una canción limpia también los objetos de sus versiones',
    files.songs.includes('artifactPaths') && files.songs.includes('deletePrivateAudio(user.id, path)'),
  ],
]

let failures = 0
for (const [label, passed] of checks) {
  console.log((passed ? 'PASS ' : 'FAIL ') + label)
  if (!passed) failures += 1
}

assert.equal(failures, 0, failures + ' music persistence contract checks failed')
console.log('Music persistence contract checks passed: ' + checks.length + '/' + checks.length)
