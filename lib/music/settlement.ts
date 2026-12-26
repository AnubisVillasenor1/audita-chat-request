import { and, eq } from 'drizzle-orm'

import { db } from '@/lib/db'
import { authUser, songs } from '@/lib/db/schema'
import { ensureOriginalArtifact, formatFromStoragePath } from '@/lib/audio/artifacts'
import { refundGenerationQuotaOnce } from '@/lib/generation-quota'
import { ingestRemoteAudio } from '@/lib/music/audio-ingest'
import { recordGenerationRights } from '@/lib/rights'
import type { MusicProviderId } from '@/lib/music/types'

/** El admin no consume cupo al reservar, así que tampoco recibe devolución. */
export async function refundFailedGenerationOnce(
  songId: string,
  userId: string,
  engine: 'local' | 'provider',
): Promise<boolean> {
  const [owner] = await db.select({ role: authUser.role }).from(authUser).where(eq(authUser.id, userId)).limit(1)
  if (owner?.role === 'admin') return false
  return refundGenerationQuotaOnce(songId, userId, engine)
}

/**
 * Cierre común de una generación con audio.
 *
 * Centraliza dos efectos que antes no existían en los callbacks: archivar el
 * audio del proveedor en almacenamiento privado (para no depender de una URL
 * temporal) y dejar la procedencia en `rights_records`. Los fallos aquí se
 * registran pero no revierten el resultado ya aplicado en `songs`.
 */

async function songContext(userId: string, songId: string) {
  const [song] = await db
    .select({ lyrics: songs.lyrics, durationSeconds: songs.durationSeconds, title: songs.title })
    .from(songs)
    .where(and(eq(songs.id, songId), eq(songs.userId, userId)))
    .limit(1)
  return song
}

export async function settleProviderAudio(input: {
  userId: string
  songId: string
  provider: MusicProviderId
  model?: string | null
  audioUrl?: string | null
  taskId?: string | null
}): Promise<{ audioUrl: string | null; storagePath: string | null; ingested: boolean }> {
  const song = await songContext(input.userId, input.songId)
  let audioUrl: string | null = input.audioUrl ?? null
  let storagePath: string | null = null
  let artifactId: string | undefined
  let ingested = false

  if (input.audioUrl) {
    const result = await ingestRemoteAudio({ userId: input.userId, songId: input.songId, url: input.audioUrl })
    if (result.ok) {
      storagePath = result.storagePath
      audioUrl = result.signedUrl
      ingested = true
      try {
        await db
          .update(songs)
          .set({ storagePath, audioUrl: result.signedUrl, updatedAt: new Date() })
          .where(and(eq(songs.id, input.songId), eq(songs.userId, input.userId)))
        const artifact = await ensureOriginalArtifact({
          userId: input.userId,
          songId: input.songId,
          storagePath: result.storagePath,
          format: result.format,
          byteSize: result.byteSize,
          contentHash: result.contentHash,
          durationSeconds: song?.durationSeconds ? Number(song.durationSeconds) : null,
          metadata: {
            provider: input.provider,
            model: input.model ?? null,
            taskId: input.taskId ?? null,
            archivedFrom: 'provider-callback',
          },
        })
        artifactId = artifact.id
      } catch (error) {
        console.error('[settlement] no se pudo archivar el audio del proveedor', error instanceof Error ? error.message : String(error))
      }
    } else {
      console.warn('[settlement] audio remoto no archivado', { songId: input.songId, provider: input.provider, reason: result.reason })
    }
  }

  try {
    await recordGenerationRights({
      userId: input.userId,
      songId: input.songId,
      artifactId,
      provider: input.provider,
      model: input.model ?? null,
      source: 'provider-api',
      hasLyrics: Boolean(song?.lyrics?.trim()),
    })
  } catch (error) {
    console.error('[settlement] no se pudo registrar la procedencia', error instanceof Error ? error.message : String(error))
  }

  return { audioUrl, storagePath, ingested }
}

/** Registra un original que ya quedó en almacenamiento privado (subida local o proveedor síncrono). */
export async function recordStoredOriginal(input: {
  userId: string
  songId: string
  provider: string
  model?: string | null
  storagePath: string
  source: 'browser-local' | 'provider-api'
  byteSize?: number | null
  contentHash?: string | null
  durationSeconds?: number | null
  metadata?: Record<string, unknown>
}): Promise<{ artifactId: string | null }> {
  const song = await songContext(input.userId, input.songId)
  const format = formatFromStoragePath(input.storagePath)
  let artifactId: string | null = null
  if (format) {
    try {
      const artifact = await ensureOriginalArtifact({
        userId: input.userId,
        songId: input.songId,
        storagePath: input.storagePath,
        format,
        byteSize: input.byteSize ?? null,
        contentHash: input.contentHash ?? null,
        durationSeconds: input.durationSeconds ?? (song?.durationSeconds ? Number(song.durationSeconds) : null),
        metadata: input.metadata ?? {},
      })
      artifactId = artifact.id
    } catch (error) {
      console.error('[settlement] no se pudo registrar el artefacto original', error instanceof Error ? error.message : String(error))
    }
  }
  try {
    await recordGenerationRights({
      userId: input.userId,
      songId: input.songId,
      artifactId,
      provider: input.provider,
      model: input.model ?? null,
      source: input.source,
      hasLyrics: Boolean(song?.lyrics?.trim()),
    })
  } catch (error) {
    console.error('[settlement] no se pudo registrar la procedencia', error instanceof Error ? error.message : String(error))
  }
  return { artifactId }
}
