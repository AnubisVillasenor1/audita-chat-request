import { createHash } from 'crypto'
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm'

import { db } from '@/lib/db'
import { audioArtifacts, songs } from '@/lib/db/schema'

/**
 * Artefactos de audio privados ligados a una canción.
 *
 * Cada fila es un objeto en el bucket privado (`<user_id>/...`) con su
 * procedencia: el original, versiones editadas (con padre y operación), stems
 * y exportaciones. La versión es monótona por canción para que la biblioteca
 * pueda mostrar un historial estable.
 */

export type AudioArtifact = typeof audioArtifacts.$inferSelect
export type ArtifactKind = 'original' | 'version' | 'stem' | 'export'
export type AudioFormat = 'wav' | 'mp3' | 'ogg' | 'm4a'

export const MIME_BY_FORMAT: Record<AudioFormat, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
}

export function formatFromStoragePath(path: string | null | undefined): AudioFormat | null {
  const match = /\.([a-z0-9]+)(?:\?|$)/i.exec(path ?? '')
  if (!match) return null
  const ext = match[1].toLowerCase()
  return ext === 'wav' || ext === 'mp3' || ext === 'ogg' || ext === 'm4a' ? ext : null
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export interface RecordArtifactInput {
  userId: string
  songId: string
  parentArtifactId?: string | null
  kind: ArtifactKind
  label: string
  format: AudioFormat
  mimeType?: string
  storagePath: string
  byteSize?: number | null
  durationSeconds?: number | null
  sampleRate?: number | null
  channels?: number | null
  contentHash?: string | null
  operation?: string | null
  parameters?: Record<string, unknown>
  metadata?: Record<string, unknown>
}

async function insertWithNextVersion(input: RecordArtifactInput): Promise<AudioArtifact> {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await db.transaction(async (tx) => {
        const [next] = await tx
          .select({ version: sql<number>`coalesce(max(${audioArtifacts.version}), 0) + 1` })
          .from(audioArtifacts)
          .where(eq(audioArtifacts.songId, input.songId))
        const [inserted] = await tx
          .insert(audioArtifacts)
          .values({
            userId: input.userId,
            songId: input.songId,
            parentArtifactId: input.parentArtifactId ?? null,
            kind: input.kind,
            label: input.label.slice(0, 80),
            format: input.format,
            mimeType: input.mimeType ?? MIME_BY_FORMAT[input.format],
            storagePath: input.storagePath,
            byteSize: input.byteSize ?? null,
            durationSeconds: input.durationSeconds == null ? null : String(input.durationSeconds),
            sampleRate: input.sampleRate ?? null,
            channels: input.channels ?? null,
            contentHash: input.contentHash ?? null,
            operation: input.operation ?? null,
            parameters: input.parameters ?? {},
            metadata: input.metadata ?? {},
            version: Number(next?.version ?? 1),
          })
          .returning()
        return inserted
      })
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('No se pudo registrar el artefacto de audio.')
}

export async function listArtifactsForSong(userId: string, songId: string): Promise<AudioArtifact[]> {
  return db
    .select()
    .from(audioArtifacts)
    .where(and(eq(audioArtifacts.userId, userId), eq(audioArtifacts.songId, songId)))
    .orderBy(asc(audioArtifacts.version))
}

export async function getArtifactForUser(userId: string, artifactId: string): Promise<AudioArtifact | undefined> {
  const [artifact] = await db
    .select()
    .from(audioArtifacts)
    .where(and(eq(audioArtifacts.id, artifactId), eq(audioArtifacts.userId, userId)))
    .limit(1)
  return artifact
}

export async function listArtifactStoragePaths(userId: string, songId: string): Promise<string[]> {
  const rows = await db
    .select({ storagePath: audioArtifacts.storagePath })
    .from(audioArtifacts)
    .where(and(eq(audioArtifacts.userId, userId), eq(audioArtifacts.songId, songId)))
  return rows.map((row) => row.storagePath)
}

/**
 * Registra el audio original de una canción una sola vez. Si ya existe un
 * artefacto original para esa ruta, lo devuelve: un callback repetido o un
 * reintento no duplica filas.
 */
export async function ensureOriginalArtifact(input: {
  userId: string
  songId: string
  storagePath: string
  format: AudioFormat
  durationSeconds?: number | null
  byteSize?: number | null
  contentHash?: string | null
  sampleRate?: number | null
  channels?: number | null
  metadata?: Record<string, unknown>
}): Promise<AudioArtifact> {
  const [existing] = await db
    .select()
    .from(audioArtifacts)
    .where(
      and(
        eq(audioArtifacts.userId, input.userId),
        eq(audioArtifacts.songId, input.songId),
        eq(audioArtifacts.kind, 'original'),
        eq(audioArtifacts.storagePath, input.storagePath),
      ),
    )
    .limit(1)
  if (existing) return existing
  return insertWithNextVersion({
    userId: input.userId,
    songId: input.songId,
    kind: 'original',
    label: 'Original',
    format: input.format,
    storagePath: input.storagePath,
    byteSize: input.byteSize ?? null,
    durationSeconds: input.durationSeconds ?? null,
    sampleRate: input.sampleRate ?? null,
    channels: input.channels ?? null,
    contentHash: input.contentHash ?? null,
    operation: null,
    parameters: {},
    metadata: input.metadata ?? {},
  })
}

export async function createDerivedArtifact(input: Omit<RecordArtifactInput, 'kind'> & { kind?: ArtifactKind }): Promise<AudioArtifact> {
  return insertWithNextVersion({
    ...input,
    kind: input.kind ?? 'version',
    contentHash: input.contentHash ?? null,
  })
}

/**
 * Registra varios artefactos derivados (por ejemplo los cuatro stems de una
 * separación) en una sola transacción: o quedan todos o no queda ninguno.
 */
export async function createDerivedArtifacts(inputs: RecordArtifactInput[]): Promise<AudioArtifact[]> {
  if (inputs.length === 0) return []
  const songId = inputs[0].songId
  if (inputs.some((input) => input.songId !== songId)) {
    throw new Error('Los artefactos derivados deben pertenecer a la misma canción.')
  }
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await db.transaction(async (tx) => {
        const [last] = await tx
          .select({ version: sql<number>`coalesce(max(${audioArtifacts.version}), 0)` })
          .from(audioArtifacts)
          .where(eq(audioArtifacts.songId, songId))
        let version = Number(last?.version ?? 0)
        const rows = inputs.map((input) => {
          version += 1
          return {
            userId: input.userId,
            songId: input.songId,
            parentArtifactId: input.parentArtifactId ?? null,
            kind: input.kind,
            label: input.label.slice(0, 80),
            format: input.format,
            mimeType: input.mimeType ?? MIME_BY_FORMAT[input.format],
            storagePath: input.storagePath,
            byteSize: input.byteSize ?? null,
            durationSeconds: input.durationSeconds == null ? null : String(input.durationSeconds),
            sampleRate: input.sampleRate ?? null,
            channels: input.channels ?? null,
            contentHash: input.contentHash ?? null,
            operation: input.operation ?? null,
            parameters: input.parameters ?? {},
            metadata: input.metadata ?? {},
            version,
          }
        })
        return tx.insert(audioArtifacts).values(rows).returning()
      })
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('No se pudieron registrar los artefactos de audio.')
}

/** Representación pública de un artefacto (sin rutas de almacenamiento). */
export function toArtifactView(artifact: AudioArtifact) {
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

export { sha256 as hashAudioBytes }

/** Estado de la canción que la UI necesita para saber si se puede editar. */
export async function getEditableSong(userId: string, songId: string) {
  const [song] = await db
    .select({
      id: songs.id,
      title: songs.title,
      engine: songs.engine,
      status: songs.status,
      storagePath: songs.storagePath,
      durationSeconds: songs.durationSeconds,
    })
    .from(songs)
    .where(and(eq(songs.id, songId), eq(songs.userId, userId)))
    .limit(1)
  return song
}

/**
 * Último artefacto WAV de la canción (o el original si aún no hay derivados).
 * Excluye los stems: separar una fuente no debe convertirla en el original que
 * se edita después; quien quiera editar un stem lo pide con su `parentArtifactId`.
 */
export async function getLatestWavArtifact(userId: string, songId: string): Promise<AudioArtifact | undefined> {
  const [latest] = await db
    .select()
    .from(audioArtifacts)
    .where(
      and(
        eq(audioArtifacts.userId, userId),
        eq(audioArtifacts.songId, songId),
        eq(audioArtifacts.format, 'wav'),
        ne(audioArtifacts.kind, 'stem'),
      ),
    )
    .orderBy(desc(audioArtifacts.version))
    .limit(1)
  return latest
}
