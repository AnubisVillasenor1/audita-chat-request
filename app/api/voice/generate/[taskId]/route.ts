import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { voiceGenerations } from '@/lib/db/schema'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ taskId: string }> }

export async function GET(request: Request, { params }: Props) {
  const { taskId } = await params
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(taskId)) return NextResponse.json({ error: 'Identificador de generación inválido.' }, { status: 400 })
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para consultar esta generación.' }, { status: 401 })
  try {
    const [generation] = await db.select({ taskId: voiceGenerations.taskId, status: voiceGenerations.status, progress: voiceGenerations.progress, errorMessage: voiceGenerations.errorMessage, audioObjectKey: voiceGenerations.audioObjectKey, createdAt: voiceGenerations.createdAt, completedAt: voiceGenerations.completedAt, parameters: voiceGenerations.parameters }).from(voiceGenerations).where(and(eq(voiceGenerations.taskId, taskId), eq(voiceGenerations.userId, user.id))).limit(1)
    if (!generation) return NextResponse.json({ error: 'Generación no encontrada.' }, { status: 404 })
    const parameters = generation.parameters as { engine?: string } | null
    return NextResponse.json({ taskId: generation.taskId, status: generation.status, progress: generation.progress, engine: parameters?.engine, error: generation.status === 'failed' ? 'La generación local no pudo completarse.' : undefined, audioUrl: generation.status === 'completed' && generation.audioObjectKey ? `/api/voice/generate/${generation.taskId}/audio` : undefined, createdAt: generation.createdAt, completedAt: generation.completedAt }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[voice-generation] status query failed', error)
    return NextResponse.json({ error: 'No se pudo consultar el estado.' }, { status: 503 })
  }
}
