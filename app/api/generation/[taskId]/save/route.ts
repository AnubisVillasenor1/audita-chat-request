import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { ensureOriginalArtifact, hashAudioBytes } from '@/lib/audio/artifacts'
import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { audioGenerationTasks, songs } from '@/lib/db/schema'
import { ingestRemoteAudio } from '@/lib/music/audio-ingest'
import { enforcePolicy } from '@/lib/rate-limit'
import { recordGenerationRights } from '@/lib/rights'
import { deletePrivateAudio, getPrivateAudio, signPrivateAudio } from '@/lib/storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const
const APP_BUCKET = 'song-audio'

function deriveTitle(prompt: string): string {
  const clean = prompt.replace(/\s+/g, ' ').trim()
  if (!clean) return 'MusicGen instrumental'
  return clean.length > 72 ? `${clean.slice(0, 69)}…` : clean
}

function metadataRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/**
 * Guarda en la biblioteca un audio terminado del worker MusicGen.
 *
 * El worker escribe el WAV en el bucket privado con la misma convención de
 * ruta que la app (`<userId>/...`). Si el objeto vive en otro bucket o con una
 * ruta antigua, se recupera mediante la URL firmada del gateway y se archiva
 * en el almacenamiento privado de la app. Después crea la canción, su
 * artefacto original y el registro de derechos del worker (MusicGen no comercial).
 */
export async function POST(request: Request, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para guardar el audio.', code: 'unauthorized' }, { status: 401 })

  const rateLimited = await enforcePolicy(
    request,
    'generation.save',
    'Demasiados guardados seguidos. Espera un minuto antes de reintentar.',
    PRIVATE_HEADERS,
    user.id,
  )
  if (rateLimited) return rateLimited

  const { taskId } = await params
  if (!UUID_RE.test(taskId)) {
    return NextResponse.json({ error: 'Identificador de tarea inválido.', code: 'invalid_request' }, { status: 400, headers: PRIVATE_HEADERS })
  }

  try {
    const [task] = await db
      .select()
      .from(audioGenerationTasks)
      .where(and(eq(audioGenerationTasks.taskId, taskId), eq(audioGenerationTasks.userId, user.id)))
      .limit(1)
    if (!task) return NextResponse.json({ error: 'Tarea no encontrada.', code: 'not_found' }, { status: 404, headers: PRIVATE_HEADERS })
    if (task.status !== 'completed' || !task.audioObjectKey) {
      return NextResponse.json({ error: 'El audio todavía no está listo para guardarse.', code: 'task_not_completed' }, { status: 409, headers: PRIVATE_HEADERS })
    }
    if (task.audioMimeType && task.audioMimeType !== 'audio/wav') {
      return NextResponse.json({ error: 'Sólo se puede guardar el WAV del worker.', code: 'unsupported_audio' }, { status: 415, headers: PRIVATE_HEADERS })
    }

    const [existingSong] = await db
      .select({ id: songs.id })
      .from(songs)
      .where(and(eq(songs.userId, user.id), eq(songs.providerTaskId, taskId)))
      .limit(1)
    if (existingSong) {
      return NextResponse.json({ songId: existingSong.id, reused: true }, { status: 200, headers: PRIVATE_HEADERS })
    }

    const meta = metadataRecord(task.spectralMetadata)
    const model = typeof meta.model === 'string' && meta.model.trim() ? meta.model.trim() : 'facebook/musicgen-small'
    const durationSeconds = task.durationSeconds == null ? null : Number(task.durationSeconds)

    let storagePath: string
    let byteSize: number
    let contentHash: string
    let signedUrl: string
    let archivedCopy: { storagePath: string } | null = null
    let songId: string

    const ownPrefix = task.audioObjectKey.startsWith(`${user.id}/`)
    if (ownPrefix && task.audioBucket === APP_BUCKET) {
      try {
        const bytes = await getPrivateAudio(user.id, task.audioObjectKey)
        storagePath = task.audioObjectKey
        byteSize = bytes.byteLength
        contentHash = hashAudioBytes(bytes)
        signedUrl = await signPrivateAudio(user.id, storagePath, 3600)
        const [inserted] = await db
          .insert(songs)
          .values({
            userId: user.id,
            title: deriveTitle(task.prompt),
            prompt: task.prompt,
            engine: 'worker',
            status: 'ready',
            storagePath,
            audioUrl: signedUrl,
            durationSeconds: durationSeconds == null ? null : String(durationSeconds),
            providerTaskId: taskId,
          })
          .returning({ id: songs.id })
        songId = inserted.id
      } catch (error) {
        console.error('[generation/save] no se pudo leer o registrar el objeto del worker', error instanceof Error ? error.message : String(error))
        return NextResponse.json({ error: 'No se pudo leer el audio generado desde el almacenamiento privado.', code: 'storage_error' }, { status: 502, headers: PRIVATE_HEADERS })
      }
    } else {
      const gatewayUrl = process.env.AUDIO_QUEUE_GATEWAY_URL
      const token = process.env.GATEWAY_INTERNAL_TOKEN
      if (!gatewayUrl || !token) {
        return NextResponse.json(
          { error: 'El audio se generó en otro bucket y el gateway no está configurado para recuperarlo.', code: 'gateway_not_configured' },
          { status: 503, headers: PRIVATE_HEADERS },
        )
      }
      let remoteUrl: string | null = null
      try {
        const response = await fetch(new URL(`/v1/audio-url/${taskId}`, gatewayUrl), {
          headers: { authorization: `Bearer ${token}` },
          cache: 'no-store',
          signal: AbortSignal.timeout(8000),
        })
        const payload = (await response.json().catch(() => null)) as { url?: unknown } | null
        if (response.ok && typeof payload?.url === 'string') remoteUrl = payload.url
      } catch {
        remoteUrl = null
      }
      if (!remoteUrl) {
        return NextResponse.json({ error: 'No se pudo preparar la descarga del audio generado.', code: 'gateway_unavailable' }, { status: 502, headers: PRIVATE_HEADERS })
      }
      const targetSongId = randomUUID()
      const ingested = await ingestRemoteAudio({ userId: user.id, songId: targetSongId, url: remoteUrl })
      if (!ingested.ok) {
        return NextResponse.json({ error: `No se pudo archivar el audio generado: ${ingested.reason}.`, code: 'ingest_failed' }, { status: 502, headers: PRIVATE_HEADERS })
      }
      archivedCopy = { storagePath: ingested.storagePath }
      try {
        await db.insert(songs).values({
          id: targetSongId,
          userId: user.id,
          title: deriveTitle(task.prompt),
          prompt: task.prompt,
          engine: 'worker',
          status: 'ready',
          storagePath: ingested.storagePath,
          audioUrl: ingested.signedUrl,
          durationSeconds: durationSeconds == null ? null : String(durationSeconds),
          providerTaskId: taskId,
        })
      } catch (error) {
        console.error('[generation/save] no se pudo crear la canción', error instanceof Error ? error.message : String(error))
        await deletePrivateAudio(user.id, ingested.storagePath).catch(() => undefined)
        return NextResponse.json({ error: 'No se pudo registrar la canción en la biblioteca.', code: 'persistence_error' }, { status: 503, headers: PRIVATE_HEADERS })
      }
      songId = targetSongId
      storagePath = ingested.storagePath
      byteSize = ingested.byteSize
      contentHash = ingested.contentHash
      signedUrl = ingested.signedUrl
    }

    let artifactId: string | null = null
    try {
      const artifact = await ensureOriginalArtifact({
        userId: user.id,
        songId,
        storagePath,
        format: 'wav',
        byteSize,
        contentHash,
        durationSeconds,
        sampleRate: task.sampleRate,
        metadata: { provider: 'worker', model, taskId, source: 'musicgen-queue', device: typeof meta.device === 'string' ? meta.device : null },
      })
      artifactId = artifact.id
    } catch (error) {
      console.error('[generation/save] no se pudo registrar el artefacto original', error instanceof Error ? error.message : String(error))
    }

    try {
      await recordGenerationRights({
        userId: user.id,
        songId,
        artifactId,
        provider: 'worker',
        model,
        source: 'worker',
      })
    } catch (error) {
      console.error('[generation/save] no se pudo registrar la procedencia', error instanceof Error ? error.message : String(error))
    }

    return NextResponse.json(
      { songId, artifactId, reused: false, model, storagePath: archivedCopy ? archivedCopy.storagePath : undefined, audioUrl: signedUrl },
      { status: 201, headers: PRIVATE_HEADERS },
    )
  } catch (error) {
    console.error('[generation/save] guardado falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No se pudo guardar el audio en la biblioteca.', code: 'save_failed' }, { status: 500, headers: PRIVATE_HEADERS })
  }
}
