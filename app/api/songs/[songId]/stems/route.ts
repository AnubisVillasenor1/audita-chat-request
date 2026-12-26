import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'

import {
  createDerivedArtifacts,
  ensureOriginalArtifact,
  formatFromStoragePath,
  getArtifactForUser,
  getEditableSong,
  hashAudioBytes,
  listArtifactsForSong,
  toArtifactView,
  type AudioArtifact,
} from '@/lib/audio/artifacts'
import { getRequestUser } from '@/lib/auth-session'
import { getStemServiceConfig } from '@/lib/music/capabilities'
import { enforcePolicy } from '@/lib/rate-limit'
import { recordGenerationRights } from '@/lib/rights'
import { requestStemSeparation, STEM_SEPARATION_MAX_BYTES } from '@/lib/stems'
import { deletePrivateAudio, getPrivateAudio, storePrivateAudio } from '@/lib/storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const

/**
 * Separación en stems de una canción propia.
 *
 * Toma el último WAV editable (nunca un stem ya separado), llama al servicio
 * Demucs por la red privada, guarda cada stem como objeto privado y registra
 * los artefactos `kind='stem'` en una sola transacción. Si la canción ya tiene
 * stems de esa misma versión, los devuelve sin volver a gastar cómputo.
 */
export async function POST(request: Request, { params }: { params: Promise<{ songId: string }> }) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para separar stems.', code: 'unauthorized' }, { status: 401 })

  const rateLimited = await enforcePolicy(
    request,
    'songs.stems',
    'Demasiadas separaciones seguidas. Espera un minuto antes de crear otra.',
    PRIVATE_HEADERS,
    user.id,
  )
  if (rateLimited) return rateLimited

  const { songId } = await params
  if (!UUID_RE.test(songId)) {
    return NextResponse.json({ error: 'Identificador de canción inválido.', code: 'invalid_request' }, { status: 400, headers: PRIVATE_HEADERS })
  }

  const config = getStemServiceConfig()
  if (!config.configured) {
    return NextResponse.json(
      {
        error: `La separación en stems no está configurada. Falta ${config.missing.join(', ')}.`,
        code: 'stem_service_not_configured',
        missing: config.missing,
      },
      { status: 503, headers: PRIVATE_HEADERS },
    )
  }

  const body = (await request.json().catch(() => null)) as { artifactId?: unknown } | null
  const requestedArtifactId = typeof body?.artifactId === 'string' && UUID_RE.test(body.artifactId) ? body.artifactId : null

  try {
    const song = await getEditableSong(user.id, songId)
    if (!song) return NextResponse.json({ error: 'Esa canción no está en tu biblioteca.', code: 'not_found' }, { status: 404, headers: PRIVATE_HEADERS })
    if (song.status !== 'ready') {
      return NextResponse.json({ error: 'La canción aún no tiene audio listo para separar.', code: 'song_not_ready' }, { status: 409, headers: PRIVATE_HEADERS })
    }

    const artifacts = await listArtifactsForSong(user.id, songId)
    let source: AudioArtifact | undefined

    if (requestedArtifactId) {
      source = await getArtifactForUser(user.id, requestedArtifactId)
      if (!source || source.songId !== songId) {
        return NextResponse.json({ error: 'La versión de origen no pertenece a esta canción.', code: 'invalid_source' }, { status: 400, headers: PRIVATE_HEADERS })
      }
    } else {
      source = artifacts.filter((artifact) => artifact.format === 'wav' && artifact.kind !== 'stem').at(-1)
    }

    // Canciones anteriores a los artefactos: el WAV original vive en `songs.storage_path`.
    if (!source && !requestedArtifactId && song.storagePath && formatFromStoragePath(song.storagePath) === 'wav') {
      source = await ensureOriginalArtifact({
        userId: user.id,
        songId,
        storagePath: song.storagePath,
        format: 'wav',
        durationSeconds: song.durationSeconds == null ? null : Number(song.durationSeconds),
      })
    }

    if (!source) {
      return NextResponse.json(
        { error: 'Sólo un WAV guardado en tu biblioteca se puede separar en stems.', code: 'no_editable_source' },
        { status: 415, headers: PRIVATE_HEADERS },
      )
    }
    if (source.format !== 'wav') {
      return NextResponse.json(
        { error: 'La separación en stems sólo admite WAV PCM. Descarga el audio original o crea una versión WAV.', code: 'unsupported_format' },
        { status: 415, headers: PRIVATE_HEADERS },
      )
    }

    const existing = artifacts.filter((artifact) => artifact.kind === 'stem' && artifact.parentArtifactId === source.id)
    if (existing.length > 0) {
      return NextResponse.json(
        { artifacts: existing.map(toArtifactView), reused: true, provider: 'demucs', sourceArtifactId: source.id },
        { status: 200, headers: PRIVATE_HEADERS },
      )
    }

    let sourceBytes: Uint8Array
    try {
      sourceBytes = await getPrivateAudio(user.id, source.storagePath)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const tooLarge = /exceeds the size limit/i.test(message)
      console.error('[stems] lectura del audio fuente falló', message)
      return NextResponse.json(
        {
          error: tooLarge ? 'El audio supera el límite de 25 MB para separar.' : 'No se pudo leer el audio fuente.',
          code: tooLarge ? 'audio_too_large' : 'storage_error',
        },
        { status: tooLarge ? 413 : 502, headers: PRIVATE_HEADERS },
      )
    }
    if (sourceBytes.byteLength > STEM_SEPARATION_MAX_BYTES) {
      return NextResponse.json({ error: 'El audio supera el límite de 25 MB para separar.', code: 'audio_too_large' }, { status: 413, headers: PRIVATE_HEADERS })
    }

    const outcome = await requestStemSeparation({
      audio: sourceBytes,
      taskId: `${songId}:${source.version}`,
      filename: source.storagePath,
    })
    if (!outcome.ok) {
      return NextResponse.json(
        { error: outcome.error, code: outcome.code, ...(outcome.missing ? { missing: outcome.missing } : {}) },
        { status: outcome.status, headers: PRIVATE_HEADERS },
      )
    }

    const stored: Array<{ storagePath: string; bytes: Uint8Array; stem: (typeof outcome.result.stems)[number] }> = []
    try {
      for (const stem of outcome.result.stems) {
        const bytes = Buffer.from(stem.audioBase64, 'base64')
        if (bytes.byteLength < 44 || bytes.subarray(0, 4).toString('ascii') !== 'RIFF' || bytes.subarray(8, 12).toString('ascii') !== 'WAVE') {
          throw new Error(`stem ${stem.name} sin cabecera WAV`)
        }
        const storagePath = `${user.id}/artifacts/${songId}/stems/${randomUUID()}.wav`
        await storePrivateAudio(user.id, storagePath, bytes, 'audio/wav')
        stored.push({ storagePath, bytes, stem })
      }
    } catch (error) {
      console.error('[stems] no se pudieron guardar los stems', error instanceof Error ? error.message : String(error))
      await Promise.all(stored.map((item) => deletePrivateAudio(user.id, item.storagePath).catch(() => undefined)))
      return NextResponse.json({ error: 'No se pudieron guardar los stems en el almacenamiento privado.', code: 'storage_error' }, { status: 502, headers: PRIVATE_HEADERS })
    }

    let created: AudioArtifact[]
    try {
      created = await createDerivedArtifacts(
        stored.map(({ storagePath, bytes, stem }) => ({
          userId: user.id,
          songId,
          parentArtifactId: source.id,
          kind: 'stem' as const,
          label: `Stem · ${stem.label}`,
          format: 'wav' as const,
          mimeType: 'audio/wav',
          storagePath,
          byteSize: bytes.byteLength,
          durationSeconds: stem.durationSeconds,
          sampleRate: stem.sampleRate,
          channels: stem.channels,
          contentHash: hashAudioBytes(bytes),
          operation: 'separate-stems',
          parameters: { stem: stem.name, model: outcome.result.model, sourceVersion: source.version },
          metadata: {
            provider: outcome.result.provider,
            engine: outcome.result.engine,
            engineVersion: outcome.result.engineVersion,
            license: outcome.result.license,
            licenseUrl: outcome.result.licenseUrl,
            sourceArtifactId: source.id,
            sourceVersion: source.version,
            peakDb: stem.peakDb,
            rmsDb: stem.rmsDb,
          },
        })),
      )
    } catch (error) {
      console.error('[stems] no se pudieron registrar los stems', error instanceof Error ? error.message : String(error))
      await Promise.all(stored.map((item) => deletePrivateAudio(user.id, item.storagePath).catch(() => undefined)))
      return NextResponse.json({ error: 'No se pudieron registrar los stems.', code: 'persistence_error' }, { status: 503, headers: PRIVATE_HEADERS })
    }

    try {
      await recordGenerationRights({
        userId: user.id,
        songId,
        artifactId: created[0]?.id ?? null,
        provider: 'demucs',
        model: outcome.result.model,
        source: 'worker',
      })
    } catch (error) {
      console.error('[stems] no se pudo registrar la procedencia', error instanceof Error ? error.message : String(error))
    }

    return NextResponse.json(
      {
        artifacts: created.map(toArtifactView),
        reused: false,
        provider: outcome.result.provider,
        model: outcome.result.model,
        sourceArtifactId: source.id,
      },
      { status: 201, headers: PRIVATE_HEADERS },
    )
  } catch (error) {
    console.error('[stems] separación falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos separar la canción en stems.', code: 'stems_failed' }, { status: 500, headers: PRIVATE_HEADERS })
  }
}
