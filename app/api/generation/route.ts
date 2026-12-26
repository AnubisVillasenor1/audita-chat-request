import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { audioGenerationTasks } from '@/lib/db/schema'
import { reserveGenerationQuota, refundGenerationQuota } from '@/lib/generation-quota'
import { isAdminUser } from '@/lib/admin-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Parameters = {
  temperature: number
  guidanceScale: number
  durationSeconds: number
  sampleRate: 32000 | 44100 | 48000
  spectralAnalysis: boolean
  seed?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export async function POST(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para generar audio.', code: 'unauthorized' }, { status: 401 })

  const body: unknown = await request.json().catch(() => null)
  if (!isRecord(body)) return NextResponse.json({ error: 'El cuerpo debe ser un objeto JSON.', code: 'invalid_request' }, { status: 400 })
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (prompt.length < 3 || prompt.length > 2000) return NextResponse.json({ error: 'El prompt debe contener entre 3 y 2000 caracteres.', code: 'invalid_prompt' }, { status: 400 })
  if (body.mode !== undefined && body.mode !== 'instrumental') return NextResponse.json({ error: 'El motor MusicGen configurado solo admite música instrumental.', code: 'unsupported_mode' }, { status: 422 })

  const raw = isRecord(body.parameters) ? body.parameters : {}
  const sampleRate = raw.sampleRate === 44100 || raw.sampleRate === 48000 ? raw.sampleRate : 32000
  const parameters: Parameters = {
    temperature: boundedNumber(raw.temperature, 1, 0, 1.5),
    guidanceScale: boundedNumber(raw.guidanceScale, 3, 1, 10),
    durationSeconds: Math.round(boundedNumber(raw.durationSeconds, 15, 5, 30)),
    sampleRate,
    spectralAnalysis: raw.spectralAnalysis !== false,
    ...(Number.isInteger(raw.seed) && (raw.seed as number) >= 0 && (raw.seed as number) <= 2147483647 ? { seed: raw.seed as number } : {}),
  }
  const idempotencyKey = request.headers.get('idempotency-key') ?? ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    return NextResponse.json({ error: 'Envía una clave Idempotency-Key UUID para evitar generaciones duplicadas.', code: 'idempotency_key_required' }, { status: 400 })
  }

  try {
    const [existing] = await db.select().from(audioGenerationTasks).where(and(eq(audioGenerationTasks.userId, user.id), eq(audioGenerationTasks.idempotencyKey, idempotencyKey))).limit(1)
    if (existing) {
      if (existing.status === 'failed' || existing.status === 'cancelled') return NextResponse.json({ error: 'La solicitud anterior terminó sin completarse. Genera una nueva clave para reintentar.', code: 'idempotency_key_used' }, { status: 409 })
      if (existing.status === 'queued') {
        const gatewayUrl = process.env.AUDIO_QUEUE_GATEWAY_URL
        const token = process.env.GATEWAY_INTERNAL_TOKEN
        if (!gatewayUrl || !token) return NextResponse.json({ error: 'El gateway de audio no está configurado.', code: 'gateway_not_configured' }, { status: 503 })
        try {
          const queued = await fetch(new URL('/v1/jobs', gatewayUrl), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ taskId: existing.taskId, userId: user.id, prompt: existing.prompt, mode: existing.mode, parameters: existing.parameters }), signal: AbortSignal.timeout(8000), cache: 'no-store' })
          if (!queued.ok) return NextResponse.json({ error: 'La tarea sigue registrada; el gateway aún no confirma la cola. Reintenta con la misma clave.', code: 'enqueue_uncertain' }, { status: 503 })
        } catch {
          return NextResponse.json({ error: 'La tarea sigue registrada; no pudimos confirmar la cola. Reintenta con la misma clave.', code: 'enqueue_uncertain' }, { status: 503 })
        }
      }
      return NextResponse.json({ taskId: existing.taskId, status: existing.status, progress: existing.progress, statusUrl: `/api/generation/${existing.taskId}` }, { status: 202, headers: { 'Cache-Control': 'no-store' } })
    }

    const quota = isAdminUser(user) ? { allowed: true, limit: 999999, used: 0, reason: null } : await reserveGenerationQuota(user.id, 'local')
    if (!quota.allowed) return NextResponse.json({ error: quota.reason ?? 'Cupo diario agotado.', code: 'quota_exceeded' }, { status: 402 })
    const taskId = randomUUID()
    try {
      await db.insert(audioGenerationTasks).values({ taskId, userId: user.id, federationId: 'FED-01', idempotencyKey, prompt, mode: 'instrumental', status: 'queued', progress: 0, parameters })
    } catch (error) {
      if (!isAdminUser(user)) await refundGenerationQuota(user.id, 'local')
      const [raced] = await db.select().from(audioGenerationTasks).where(and(eq(audioGenerationTasks.userId, user.id), eq(audioGenerationTasks.idempotencyKey, idempotencyKey))).limit(1)
      if (raced && raced.status !== 'failed' && raced.status !== 'cancelled') return NextResponse.json({ taskId: raced.taskId, status: raced.status, progress: raced.progress, statusUrl: `/api/generation/${raced.taskId}` }, { status: 202, headers: { 'Cache-Control': 'no-store' } })
      throw error
    }

    const gatewayUrl = process.env.AUDIO_QUEUE_GATEWAY_URL
    const token = process.env.GATEWAY_INTERNAL_TOKEN
    if (!gatewayUrl || !token) {
      await db.update(audioGenerationTasks).set({ status: 'failed', errorMessage: 'Gateway de audio no configurado.', completedAt: new Date() }).where(eq(audioGenerationTasks.taskId, taskId))
      if (!isAdminUser(user)) await refundGenerationQuota(user.id, 'local')
      return NextResponse.json({ error: 'El gateway de audio no está configurado.', code: 'gateway_not_configured' }, { status: 503 })
    }

    try {
      const response = await fetch(new URL('/v1/jobs', gatewayUrl), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ taskId, userId: user.id, prompt, mode: 'instrumental', parameters }), signal: AbortSignal.timeout(8000), cache: 'no-store' })
      if (!response.ok) {
        if (response.status >= 500) throw new Error(`Gateway responded ${response.status}`)
        await db.update(audioGenerationTasks).set({ status: 'failed', errorMessage: 'El gateway rechazó la solicitud.', completedAt: new Date() }).where(eq(audioGenerationTasks.taskId, taskId))
        if (!isAdminUser(user)) await refundGenerationQuota(user.id, 'local')
        return NextResponse.json({ error: 'El gateway rechazó la solicitud. El cupo fue devuelto.', code: 'enqueue_rejected' }, { status: 502 })
      }
    } catch {
      return NextResponse.json({ error: 'No pudimos confirmar la cola. Reintenta con la misma clave para evitar duplicados.', code: 'enqueue_uncertain' }, { status: 503 })
    }
    return NextResponse.json({ taskId, status: 'queued', progress: 0, statusUrl: `/api/generation/${taskId}` }, { status: 202, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('[generation] Neon persistence failed', error)
    return NextResponse.json({ error: 'No se pudo registrar la tarea.', code: 'persistence_error' }, { status: 503 })
  }
}
