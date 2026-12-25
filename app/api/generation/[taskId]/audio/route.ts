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
    return NextResponse.json({ error: 'Identificador de tarea inválido.' }, { status: 400 })
  }

  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para descargar el audio.' }, { status: 401 })

  try {
    const [task] = await db
      .select({ status: audioGenerationTasks.status, userId: audioGenerationTasks.userId })
      .from(audioGenerationTasks)
      .where(and(eq(audioGenerationTasks.taskId, taskId), eq(audioGenerationTasks.userId, user.id)))
      .limit(1)

    if (!task || task.userId !== user.id) return NextResponse.json({ error: 'Tarea no encontrada.' }, { status: 404 })
    if (task.status !== 'completed') return NextResponse.json({ error: 'El audio todavía no está disponible.' }, { status: 409 })

    const gatewayUrl = process.env.AUDIO_QUEUE_GATEWAY_URL
    const token = process.env.GATEWAY_INTERNAL_TOKEN
    if (!gatewayUrl || !token) return NextResponse.json({ error: 'El servicio de audio no está configurado.' }, { status: 503 })

    const response = await fetch(new URL(`/v1/audio-url/${taskId}`, gatewayUrl), {
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return NextResponse.json({ error: 'No se pudo preparar la descarga.' }, { status: 503 })

    const result = await response.json() as { url?: string }
    const validUrl = result.url && (process.env.NODE_ENV === 'production'
      ? result.url.startsWith('https://')
      : result.url.startsWith('https://') || result.url.startsWith('http://'))
    if (!validUrl) return NextResponse.json({ error: 'URL de audio inválida.' }, { status: 502 })

    return new NextResponse(null, {
      status: 302,
      headers: { Location: result.url!, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    })
  } catch (error) {
    console.error('[generation] audio lookup failed', error)
    return NextResponse.json({ error: 'El almacenamiento no está disponible.' }, { status: 503 })
  }
}
