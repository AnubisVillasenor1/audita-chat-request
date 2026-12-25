import { and, eq, gt, isNull } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { verifyCallbackSignature } from '@/lib/callback-signature'
import { verifyCallbackSignatureBody } from '@/lib/security/hmac'
import { setTaskStatus } from '@/lib/music/task-store'
import { db } from '@/lib/db'
import { generationCallbackTickets, songs } from '@/lib/db/schema'

export const runtime = 'nodejs'

function normalizeStatus(raw: unknown): 'ready' | 'error' | 'pending' {
  const status = String(raw ?? '').toLowerCase()
  if (['failed', 'error', 'fail'].includes(status)) return 'error'
  if (['completed', 'complete', 'succeeded', 'success', 'ready', 'done'].includes(status)) return 'ready'
  return 'pending'
}

function normalizeAudio(payload: Record<string, unknown>): { url: string | null; duration: number | null } {
  const output = payload.output
  const metadata = payload.metadata && typeof payload.metadata === 'object' ? payload.metadata as Record<string, unknown> : {}
  const candidates = [payload.audioUrl, payload.audio_url, Array.isArray(output) ? output[0] : undefined, output && typeof output === 'object' ? (output as Record<string, unknown>).audio : undefined, metadata.audioUrl]
  const url = candidates.find((value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value)) ?? null
  const duration = Number(metadata.duration ?? payload.duration ?? NaN)
  return { url, duration: Number.isFinite(duration) && duration > 0 && duration < 3600 ? duration : null }
}

export async function POST(request: Request) {
  const rawBody = await request.text()
  const url = new URL(request.url)
  const querySongId = url.searchParams.get('songId')
  const queryNonce = url.searchParams.get('nonce')
  const queryReason = querySongId ? await verifyCallbackSignature(querySongId, url.searchParams.get('sig'), url.searchParams.get('exp'), queryNonce) : 'missing'
  const queryOk = queryReason === 'ok'
  if (!verifyCallbackSignatureBody(rawBody, request.headers.get('x-signature')) && !queryOk) return NextResponse.json({ error: 'Firma del callback inválida.', code: 'signature_invalid' }, { status: 401 })
  let payload: Record<string, unknown> | null
  try {
    const parsed: unknown = JSON.parse(rawBody)
    payload = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch { payload = null }
  if (!payload) return NextResponse.json({ error: 'El cuerpo del callback no es JSON válido.', code: 'invalid_request' }, { status: 400 })

  const taskId = String(payload.taskId ?? payload.id ?? payload.request_id ?? '').trim()
  if (!queryOk && !taskId) return NextResponse.json({ error: 'taskId es obligatorio.', code: 'invalid_request' }, { status: 400 })
  const status = normalizeStatus(payload.status ?? payload.state)
  if (status === 'pending') return NextResponse.json({ received: true, ignored: 'pending' })
  const { url: audioUrl, duration } = normalizeAudio(payload)
  const finalStatus = status === 'ready' && audioUrl ? 'ready' : 'error'
  const errorMsg = payload.error && typeof payload.error === 'object' ? String((payload.error as Record<string, unknown>).message ?? 'El proveedor no pudo completar la tarea.') : String(payload.error ?? payload.errorMsg ?? '')
  const songId = queryOk ? querySongId : null

  try {
    const result = await db.transaction(async (tx) => {
      const [song] = songId
        ? await tx.select({ id: songs.id, status: songs.status }).from(songs).where(eq(songs.id, songId!)).limit(1)
        : await tx.select({ id: songs.id, status: songs.status }).from(songs).where(eq(songs.providerTaskId, taskId)).limit(1)
      if (!song) return 'not_found'
      if (!['generating', 'queued'].includes(song.status)) return ['ready', 'error'].includes(song.status) ? 'replay' : 'invalid_state'
      if (queryOk && queryNonce) {
        const tickets = await tx.update(generationCallbackTickets).set({ consumedAt: new Date() }).where(and(eq(generationCallbackTickets.nonce, queryNonce), eq(generationCallbackTickets.songId, song.id), gt(generationCallbackTickets.expiresAt, new Date()), isNull(generationCallbackTickets.consumedAt))).returning({ nonce: generationCallbackTickets.nonce })
        if (!tickets.length) return 'invalid_ticket'
      }
      const updates = await tx.update(songs).set({ status: finalStatus, audioUrl: finalStatus === 'ready' ? audioUrl : null, durationSeconds: finalStatus === 'ready' && duration ? String(duration) : null, error: finalStatus === 'error' ? (errorMsg || 'El proveedor no pudo completar la tarea.') : null, updatedAt: new Date() }).where(and(eq(songs.id, song.id), eq(songs.status, song.status))).returning({ id: songs.id })
      return updates.length ? 'applied' : 'invalid_state'
    })
    if (taskId) setTaskStatus(taskId, finalStatus === 'ready' ? 'completed' : 'failed', { audioUrl: audioUrl ?? undefined, error: errorMsg || undefined })
    if (result === 'applied') return NextResponse.json({ received: true, result: finalStatus })
    if (result === 'replay') return NextResponse.json({ received: true, result: finalStatus, duplicate: true })
    if (result === 'not_found') return NextResponse.json({ error: 'Canción no encontrada.', code: 'not_found' }, { status: 404 })
    return NextResponse.json({ error: 'El ticket o estado del callback no es válido.', code: 'invalid_callback' }, { status: 401 })
  } catch (error) {
    console.error('[callback] Neon update failed', error)
    return NextResponse.json({ error: 'No se pudo registrar el resultado.', code: 'update_failed' }, { status: 500 })
  }
}
