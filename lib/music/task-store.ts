import { randomUUID } from 'crypto'
import { and, desc, eq, inArray } from 'drizzle-orm'

import { db } from '@/lib/db'
import { musicTasks } from '@/lib/db/schema'
import type { GenerateMusicRequest, MusicTask, MusicTaskStatus } from '@/lib/music/types'

/**
 * Almacén persistente de tareas musicales.
 *
 * Antes era un `Map` del proceso: al reiniciar o al atender un callback en otra
 * instancia, el estado fino desaparecía. Ahora vive en `music_tasks` (Neon) y
 * la fila `songs` sigue siendo la verdad de la biblioteca. Las transiciones son
 * condicionales sobre el estado actual para que dos instancias no se pisen.
 */

export interface TaskRecord {
  taskId: string
  songId: string | null
  userId: string
  provider: MusicTask['provider']
  model?: string
  status: MusicTaskStatus
  request: GenerateMusicRequest
  attempts: number
  maxAttempts: number
  error?: string
  audioUrl?: string
  storagePath?: string
  startedAt?: string
  completedAt?: string
  createdAt: string
  updatedAt: string
}

type TaskRow = typeof musicTasks.$inferSelect

function toRecord(row: TaskRow): TaskRecord {
  return {
    taskId: row.taskId,
    songId: row.songId,
    userId: row.userId,
    provider: row.provider as MusicTask['provider'],
    model: row.model ?? undefined,
    status: row.status as MusicTaskStatus,
    request: (row.request ?? {}) as GenerateMusicRequest,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    error: row.error ?? undefined,
    audioUrl: row.audioUrl ?? undefined,
    storagePath: row.storagePath ?? undefined,
    startedAt: row.startedAt?.toISOString(),
    completedAt: row.completedAt?.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** No persistimos la URL firmada de callback: es de un solo uso y caduca. */
function persistableRequest(request: GenerateMusicRequest): GenerateMusicRequest {
  const { callbackUrl: _callbackUrl, ownerId: _ownerId, ...rest } = request
  return rest
}

export async function createTask(input: {
  taskId: string
  songId?: string | null
  userId: string
  provider: MusicTask['provider']
  model?: string
  request: GenerateMusicRequest
  status?: MusicTaskStatus
  attempts?: number
  maxAttempts?: number
}): Promise<TaskRecord> {
  const now = new Date()
  const [inserted] = await db
    .insert(musicTasks)
    .values({
      taskId: input.taskId,
      songId: input.songId ?? null,
      userId: input.userId,
      provider: input.provider,
      model: input.model ?? null,
      status: input.status ?? 'queued',
      request: persistableRequest(input.request),
      attempts: input.attempts ?? 1,
      maxAttempts: input.maxAttempts ?? 3,
      startedAt: input.status === 'processing' ? now : null,
      completedAt: input.status && ['completed', 'failed', 'cancelled'].includes(input.status) ? now : null,
    })
    .onConflictDoNothing({ target: musicTasks.taskId })
    .returning()

  if (inserted) return toRecord(inserted)
  const existing = await getTask(input.taskId)
  if (!existing) throw new Error('No se pudo registrar ni leer la tarea musical.')
  return existing
}

export async function getTask(taskId: string): Promise<TaskRecord | undefined> {
  const [row] = await db.select().from(musicTasks).where(eq(musicTasks.taskId, taskId)).limit(1)
  return row ? toRecord(row) : undefined
}

export async function getTaskForUser(taskId: string, userId: string): Promise<TaskRecord | undefined> {
  const [row] = await db
    .select()
    .from(musicTasks)
    .where(and(eq(musicTasks.taskId, taskId), eq(musicTasks.userId, userId)))
    .limit(1)
  return row ? toRecord(row) : undefined
}

export async function getLatestTaskForSong(songId: string, userId?: string): Promise<TaskRecord | undefined> {
  const where = userId ? and(eq(musicTasks.songId, songId), eq(musicTasks.userId, userId)) : eq(musicTasks.songId, songId)
  const [row] = await db.select().from(musicTasks).where(where).orderBy(desc(musicTasks.createdAt)).limit(1)
  return row ? toRecord(row) : undefined
}

export async function listTasksForSong(songId: string, userId: string): Promise<TaskRecord[]> {
  const rows = await db
    .select()
    .from(musicTasks)
    .where(and(eq(musicTasks.songId, songId), eq(musicTasks.userId, userId)))
    .orderBy(desc(musicTasks.createdAt))
  return rows.map(toRecord)
}

export interface TaskSettlement {
  audioUrl?: string
  error?: string
  model?: string
  storagePath?: string
}

function settlementValues(status: MusicTaskStatus, extra: TaskSettlement) {
  const now = new Date()
  return {
    status,
    ...(extra.audioUrl !== undefined ? { audioUrl: extra.audioUrl } : {}),
    ...(extra.error !== undefined ? { error: extra.error } : {}),
    ...(extra.model !== undefined ? { model: extra.model } : {}),
    ...(extra.storagePath !== undefined ? { storagePath: extra.storagePath } : {}),
    ...(status === 'processing' ? { startedAt: now } : {}),
    ...(['completed', 'failed', 'cancelled'].includes(status) ? { completedAt: now } : {}),
    updatedAt: now,
  }
}

/** Sólo avanza si la tarea sigue en un estado no terminal; devuelve `undefined` si ya se resolvió. */
export async function setTaskStatus(
  taskId: string,
  status: MusicTaskStatus,
  extra: TaskSettlement = {},
): Promise<TaskRecord | undefined> {
  const [updated] = await db
    .update(musicTasks)
    .set(settlementValues(status, extra))
    .where(
      status === 'queued' || status === 'processing'
        ? eq(musicTasks.taskId, taskId)
        : and(eq(musicTasks.taskId, taskId), inArray(musicTasks.status, ['queued', 'processing'])),
    )
    .returning()
  return updated ? toRecord(updated) : undefined
}

/**
 * Resuelve las tareas activas de una canción. Los callbacks de proveedores que
 * no reenvían el `taskId` original (o lo cambian) se apoyan en el `songId`
 * firmado, que es la referencia estable.
 */
export async function settleTasksForSong(
  songId: string,
  status: MusicTaskStatus,
  extra: TaskSettlement = {},
): Promise<TaskRecord[]> {
  const updated = await db
    .update(musicTasks)
    .set(settlementValues(status, extra))
    .where(and(eq(musicTasks.songId, songId), inArray(musicTasks.status, ['queued', 'processing'])))
    .returning()
  return updated.map(toRecord)
}

export async function setTaskProgress(taskId: string, status: MusicTaskStatus): Promise<void> {
  await db
    .update(musicTasks)
    .set({ status, ...(status === 'processing' ? { startedAt: new Date() } : {}), updatedAt: new Date() })
    .where(and(eq(musicTasks.taskId, taskId), inArray(musicTasks.status, ['queued', 'processing'])))
}

export function createTaskId(prefix = 'task'): string {
  return `${prefix}_${randomUUID()}`
}
