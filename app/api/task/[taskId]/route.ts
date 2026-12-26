import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { songs } from '@/lib/db/schema'
import { getTaskForUser, listTasksForSong } from '@/lib/music/task-store'

export const runtime = 'nodejs'

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const

/**
 * Estado de una generación (`GET /api/task/{taskId}`).
 *
 * La verdad es la fila `songs` filtrada por `user_id`: sin ese filtro,
 * conocer un `provider_task_id` ajeno bastaba para escuchar su audio y su
 * prompt. El audio solo se devuelve si la fila es propia.
 */
export async function GET(request: Request, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para consultar tareas.', code: 'unauthorized' }, { status: 401 })

  const { taskId } = await params
  let id = typeof taskId === 'string' ? taskId.trim() : ''
  if (!id || id.length > 200) return NextResponse.json({ error: 'Identificador de tarea inválido.', code: 'invalid_request' }, { status: 400 })
  id = id.slice(0, 120)

  let song
  try {
    ;[song] = await db.select({
      id: songs.id,
      status: songs.status,
      engine: songs.engine,
      audioUrl: songs.audioUrl,
      error: songs.error,
      providerTaskId: songs.providerTaskId,
    }).from(songs)
      .where(and(eq(songs.providerTaskId, id), eq(songs.userId, user.id)))
      .limit(1)
  } catch (error) {
    console.error('[task] lectura Neon falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos consultar la tarea.', code: 'read_failed' }, { status: 500 })
  }
  if (!song) return NextResponse.json({ error: 'Tarea no encontrada.', code: 'not_found' }, { status: 404 })

  // El estado operativo vive en `music_tasks`; si la fila es anterior a la
  // migración, la respuesta sigue funcionando con los datos de `songs`.
  const [task, history] = await Promise.all([
    getTaskForUser(id, user.id).catch(() => undefined),
    listTasksForSong(song.id, user.id).catch(() => []),
  ])

  const status =
    song.status === 'ready' ? 'completed' : song.status === 'error' ? 'failed' : song.status === 'generating' ? 'processing' : 'queued'
  const attempts = task?.attempts ?? history.length
  const maxAttempts = task?.maxAttempts ?? 3
  const retryAvailable = song.engine === 'provider' && status === 'failed' && history.length > 0 && history.length < maxAttempts

  return NextResponse.json(
    {
      data: {
        taskId: id,
        status,
        audioUrl: song.audioUrl ?? null,
        error: song.error ?? null,
        provider: task?.provider ?? process.env.MUSIC_PROVIDER ?? undefined,
        model: task?.model ?? null,
        attempts,
        maxAttempts,
      },
      songId: song.id,
      dbStatus: song.status,
      retry: { available: retryAvailable, attempts, maxAttempts, endpoint: `/api/task/${encodeURIComponent(id)}/retry` },
    },
    { headers: PRIVATE_HEADERS },
  )
}
