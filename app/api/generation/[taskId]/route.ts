import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { audioGenerationTasks } from '@/lib/db/schema'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await context.params
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(taskId)) {
    return NextResponse.json({ error: 'Identificador de tarea inválido.', code: 'invalid_task_id' }, { status: 400 })
  }

  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para consultar la tarea.', code: 'unauthorized' }, { status: 401 })

  try {
    const [task] = await db
      .select({
        taskId: audioGenerationTasks.taskId,
        userId: audioGenerationTasks.userId,
        status: audioGenerationTasks.status,
        progress: audioGenerationTasks.progress,
        errorMessage: audioGenerationTasks.errorMessage,
        createdAt: audioGenerationTasks.createdAt,
        startedAt: audioGenerationTasks.startedAt,
        completedAt: audioGenerationTasks.completedAt,
        durationSeconds: audioGenerationTasks.durationSeconds,
        sampleRate: audioGenerationTasks.sampleRate,
        byteSize: audioGenerationTasks.byteSize,
        contentHash: audioGenerationTasks.contentHash,
        spectralMetadata: audioGenerationTasks.spectralMetadata,
      })
      .from(audioGenerationTasks)
      .where(and(eq(audioGenerationTasks.taskId, taskId), eq(audioGenerationTasks.userId, user.id)))
      .limit(1)

    if (!task || task.userId !== user.id) {
      return NextResponse.json({ error: 'Tarea no encontrada.', code: 'not_found' }, { status: 404 })
    }

    return NextResponse.json({
      taskId: task.taskId,
      status: task.status,
      progress: task.progress,
      audioUrl: task.status === 'completed' ? `/api/generation/${task.taskId}/audio` : null,
      spectralMetadata: task.spectralMetadata,
      error: task.errorMessage,
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      completedAt: task.completedAt,
      durationSeconds: task.durationSeconds,
      sampleRate: task.sampleRate,
      byteSize: task.byteSize,
      contentHash: task.contentHash,
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('[generation] status query failed', error)
    return NextResponse.json({ error: 'No se pudo consultar el estado.', code: 'status_unavailable' }, { status: 503 })
  }
}
