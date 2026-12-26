import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'

import {
  createDerivedArtifact,
  formatFromStoragePath,
  getArtifactForUser,
  getEditableSong,
  getLatestWavArtifact,
  hashAudioBytes,
  ensureOriginalArtifact,
  listArtifactsForSong,
  MIME_BY_FORMAT,
  type AudioArtifact,
} from '@/lib/audio/artifacts'
import { applyWavOperations, normalizeOperations, WavError } from '@/lib/audio/wav-dsp.mjs'
import { getRequestUser } from '@/lib/auth-session'
import { getStemServiceConfig, storageConfigured } from '@/lib/music/capabilities'
import { enforcePolicy } from '@/lib/rate-limit'
import { getRightsForSong } from '@/lib/rights'
import { deletePrivateAudio, getPrivateAudio, storePrivateAudio } from '@/lib/storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const

function artifactView(artifact: AudioArtifact) {
  return {
    id: artifact.id,
    kind: artifact.kind,
    label: artifact.label,
    format: artifact.format,
    mimeType: artifact.mimeType,
    version: artifact.version,
    parentArtifactId: artifact.parentArtifactId,
    operation: artifact.operation,
    parameters: artifact.parameters,
    metadata: artifact.metadata,
    byteSize: artifact.byteSize,
    durationSeconds: artifact.durationSeconds == null ? null : Number(artifact.durationSeconds),
    sampleRate: artifact.sampleRate,
    channels: artifact.channels,
    contentHash: artifact.contentHash,
    createdAt: artifact.createdAt,
    editable: artifact.format === 'wav',
    downloadUrl: `/api/artifacts/${artifact.id}/audio`,
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ songId: string }> }) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para ver las versiones.', code: 'unauthorized' }, { status: 401 })
  const { songId } = await params
  if (!UUID_RE.test(songId)) return NextResponse.json({ error: 'Identificador de canción inválido.', code: 'invalid_request' }, { status: 400 })

  try {
    const song = await getEditableSong(user.id, songId)
    if (!song) return NextResponse.json({ error: 'Esa canción no está en tu biblioteca.', code: 'not_found' }, { status: 404 })
    const [artifacts, rights] = await Promise.all([listArtifactsForSong(user.id, songId), getRightsForSong(user.id, songId)])
    const songFormat = formatFromStoragePath(song.storagePath)
    const stemService = getStemServiceConfig()
    return NextResponse.json(
      {
        stems: {
          available: stemService.configured && storageConfigured(),
          label: 'Separación en stems (Demucs, MIT)',
          model: 'htdemucs',
          missing: stemService.missing,
        },
        song: {
          id: song.id,
          title: song.title,
          engine: song.engine,
          status: song.status,
          editable: storageConfigured() && (songFormat === 'wav' || artifacts.some((artifact) => artifact.format === 'wav')),
        },
        artifacts: artifacts.map(artifactView),
        rights: rights.map((record) => ({
          id: record.id,
          provider: record.provider,
          model: record.model,
          source: record.source,
          licenseName: record.licenseName,
          licenseUrl: record.licenseUrl,
          commercialUse: record.commercialUse,
          consentRequired: record.consentRequired,
          consentStatus: record.consentStatus,
          consentNote: record.consentNote,
          notes: record.notes,
          createdAt: record.createdAt,
        })),
      },
      { headers: PRIVATE_HEADERS },
    )
  } catch (error) {
    console.error('[artifacts] listado falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos cargar las versiones.', code: 'read_failed' }, { status: 500 })
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ songId: string }> }) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para editar.', code: 'unauthorized' }, { status: 401 })

  const rateLimited = await enforcePolicy(
    request,
    'songs.edit',
    'Demasiadas ediciones seguidas. Espera un minuto antes de crear otra versión.',
    PRIVATE_HEADERS,
    user.id,
  )
  if (rateLimited) return rateLimited

  const { songId } = await params
  if (!UUID_RE.test(songId)) return NextResponse.json({ error: 'Identificador de canción inválido.', code: 'invalid_request' }, { status: 400 })

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'El cuerpo debe ser un objeto JSON.', code: 'invalid_request' }, { status: 400 })

  let operations
  try {
    operations = normalizeOperations(body.operations)
  } catch (error) {
    const message = error instanceof WavError ? error.message : 'Operaciones de edición inválidas.'
    return NextResponse.json({ error: message, code: 'invalid_operations' }, { status: 400 })
  }

  if (!storageConfigured()) {
    return NextResponse.json({ error: 'El almacenamiento privado no está configurado para guardar versiones.', code: 'storage_not_configured' }, { status: 503 })
  }

  const rawLabel = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : ''
  const parentArtifactId = typeof body.parentArtifactId === 'string' && UUID_RE.test(body.parentArtifactId) ? body.parentArtifactId : null

  try {
    const song = await getEditableSong(user.id, songId)
    if (!song) return NextResponse.json({ error: 'Esa canción no está en tu biblioteca.', code: 'not_found' }, { status: 404 })
    if (song.status !== 'ready') {
      return NextResponse.json({ error: 'La canción aún no tiene audio listo para editar.', code: 'song_not_ready' }, { status: 409 })
    }

    let source: AudioArtifact | undefined
    if (parentArtifactId) {
      source = await getArtifactForUser(user.id, parentArtifactId)
      if (!source || source.songId !== songId) {
        return NextResponse.json({ error: 'La versión de origen no pertenece a esta canción.', code: 'invalid_parent' }, { status: 400 })
      }
    } else {
      source = await getLatestWavArtifact(user.id, songId)
    }

    // Canciones anteriores a los artefactos: el WAV original vive en `songs.storage_path`.
    if (!source && song.storagePath && formatFromStoragePath(song.storagePath) === 'wav') {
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
        { error: 'Sólo las canciones con audio WAV guardado se pueden editar aquí.', code: 'no_editable_source' },
        { status: 415 },
      )
    }
    if (source.format !== 'wav') {
      return NextResponse.json(
        { error: 'La edición en servidor sólo admite WAV PCM. Descarga el audio original para editarlo en tu DAW.', code: 'unsupported_format' },
        { status: 415 },
      )
    }

    let sourceBytes: Uint8Array
    try {
      sourceBytes = await getPrivateAudio(user.id, source.storagePath)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const tooLarge = /exceeds the size limit/i.test(message)
      console.error('[artifacts] lectura del audio fuente falló', message)
      return NextResponse.json(
        { error: tooLarge ? 'El audio supera el límite de 25 MB para edición.' : 'No se pudo leer el audio fuente.', code: tooLarge ? 'too_large' : 'storage_error' },
        { status: tooLarge ? 413 : 502 },
      )
    }

    let processed
    try {
      processed = applyWavOperations(sourceBytes, operations)
    } catch (error) {
      if (error instanceof WavError) {
        const status = error.code === 'unsupported_format' ? 415 : error.code === 'too_large' ? 413 : 400
        return NextResponse.json({ error: error.message, code: error.code }, { status })
      }
      throw error
    }

    const objectId = randomUUID()
    const storagePath = `${user.id}/artifacts/${songId}/${objectId}.wav`
    const contentHash = hashAudioBytes(processed.bytes)
    try {
      await storePrivateAudio(user.id, storagePath, processed.bytes, MIME_BY_FORMAT.wav)
    } catch (error) {
      console.error('[artifacts] no se pudo guardar la versión', error instanceof Error ? error.message : String(error))
      return NextResponse.json({ error: 'No se pudo guardar la nueva versión.', code: 'storage_error' }, { status: 502 })
    }

    try {
      const artifact = await createDerivedArtifact({
        userId: user.id,
        songId,
        parentArtifactId: source.id,
        label: rawLabel || `Versión ${operations.map((op) => op.type).join(' + ')}`,
        format: 'wav',
        storagePath,
        byteSize: processed.bytes.byteLength,
        durationSeconds: processed.info.durationSeconds,
        sampleRate: processed.info.sampleRate,
        channels: processed.info.channels,
        contentHash,
        operation: operations.map((op) => op.type).join('+'),
        parameters: { operations },
        metadata: { applied: processed.applied, sourceArtifactId: source.id, sourceVersion: source.version },
      })
      return NextResponse.json({ artifact: artifactView(artifact) }, { status: 201, headers: PRIVATE_HEADERS })
    } catch (error) {
      console.error('[artifacts] no se pudo registrar la versión', error instanceof Error ? error.message : String(error))
      await deletePrivateAudio(user.id, storagePath).catch(() => undefined)
      return NextResponse.json({ error: 'No se pudo registrar la nueva versión.', code: 'persistence_error' }, { status: 503 })
    }
  } catch (error) {
    console.error('[artifacts] edición falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos procesar la edición.', code: 'edit_failed' }, { status: 500 })
  }
}
