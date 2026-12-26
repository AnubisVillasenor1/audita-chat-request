import { and, eq, gt, isNull } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { verifyCallbackSignature } from '@/lib/callback-signature'
import { db } from '@/lib/db'
import { generationCallbackTickets, songs } from '@/lib/db/schema'
import { resolveActiveProvider } from '@/lib/music/capabilities'
import { refundFailedGenerationOnce, settleProviderAudio } from '@/lib/music/settlement'
import { getLatestTaskForSong, settleTasksForSong } from '@/lib/music/task-store'
import type { MusicProviderId } from '@/lib/music/types'
import { verifyCallbackSignatureBody } from '@/lib/security/hmac'

export const runtime = 'nodejs'

/** Un callback sólo trae estado y una URL; 64 KB sobran y acotan el abuso. */
const MAX_CALLBACK_BYTES = 64 * 1024

type CallbackSong = {
  id: string
  userId: string
  engine: string
  providerTaskId: string | null
}

type CallbackOutcome =
  | { outcome: 'applied'; song: CallbackSong }
  | { outcome: 'replay' | 'not_found' | 'invalid_state' | 'invalid_ticket' | 'task_mismatch' }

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

const OUTCOME_RESPONSES: Record<Exclude<CallbackOutcome['outcome'], 'applied'>, { status: number; body: Record<string, unknown> }> = {
  not_found: { status: 404, body: { error: 'Canción no encontrada.', code: 'not_found' } },
  replay: { status: 200, body: { received: true, duplicate: true } },
  invalid_state: { status: 401, body: { error: 'El ticket o estado del callback no es válido.', code: 'invalid_callback' } },
  invalid_ticket: { status: 401, body: { error: 'El ticket o estado del callback no es válido.', code: 'invalid_callback' } },
  task_mismatch: { status: 401, body: { error: 'La tarea del callback no corresponde a la canción.', code: 'task_mismatch' } },
}

export async function POST(request: Request) {
  const rawBody = await request.text()
  if (rawBody.length > MAX_CALLBACK_BYTES) {
    return NextResponse.json({ error: 'El callback es demasiado grande.', code: 'payload_too_large' }, { status: 413 })
  }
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

  const taskId = String(payload.taskId ?? payload.id ?? payload.request_id ?? '').trim().slice(0, 200)
  if (!queryOk && !taskId) return NextResponse.json({ error: 'taskId es obligatorio.', code: 'invalid_request' }, { status: 400 })
  const status = normalizeStatus(payload.status ?? payload.state)
  if (status === 'pending') return NextResponse.json({ received: true, ignored: 'pending' })
  const { url: audioUrl, duration } = normalizeAudio(payload)
  const finalStatus = status === 'ready' && audioUrl ? 'ready' : 'error'
  const errorMsg = (payload.error && typeof payload.error === 'object' ? String((payload.error as Record<string, unknown>).message ?? 'El proveedor no pudo completar la tarea.') : String(payload.error ?? payload.errorMsg ?? '')).slice(0, 500)
  const songId = queryOk ? querySongId : null

  try {
    const result = await db.transaction(async (tx): Promise<CallbackOutcome> => {
      const [song] = songId
        ? await tx.select({ id: songs.id, status: songs.status, userId: songs.userId, engine: songs.engine, providerTaskId: songs.providerTaskId }).from(songs).where(eq(songs.id, songId!)).limit(1)
        : await tx.select({ id: songs.id, status: songs.status, userId: songs.userId, engine: songs.engine, providerTaskId: songs.providerTaskId }).from(songs).where(eq(songs.providerTaskId, taskId)).limit(1)
      if (!song) return { outcome: 'not_found' }
      if (!['generating', 'queued'].includes(song.status)) return { outcome: ['ready', 'error'].includes(song.status) ? 'replay' : 'invalid_state' }
      // El taskId del cuerpo debe ser el mismo que originó la canción firmada:
      // impide que un callback válido de una tarea se use para otra.
      if (taskId && song.providerTaskId && song.providerTaskId !== taskId.slice(0, 120)) {
        console.warn('[callback] taskId no coincide con la canción', { songId: song.id })
        return { outcome: 'task_mismatch' }
      }
      if (queryOk && queryNonce) {
        const tickets = await tx.update(generationCallbackTickets).set({ consumedAt: new Date() }).where(and(eq(generationCallbackTickets.nonce, queryNonce), eq(generationCallbackTickets.songId, song.id), gt(generationCallbackTickets.expiresAt, new Date()), isNull(generationCallbackTickets.consumedAt))).returning({ nonce: generationCallbackTickets.nonce })
        if (!tickets.length) return { outcome: 'invalid_ticket' }
      }
      const updates = await tx.update(songs).set({ status: finalStatus, audioUrl: finalStatus === 'ready' ? audioUrl : null, durationSeconds: finalStatus === 'ready' && duration ? String(duration) : null, error: finalStatus === 'error' ? (errorMsg || 'El proveedor no pudo completar la tarea.') : null, updatedAt: new Date() }).where(and(eq(songs.id, song.id), eq(songs.status, song.status))).returning({ id: songs.id })
      if (!updates.length) return { outcome: 'invalid_state' }
      return { outcome: 'applied', song: { id: song.id, userId: song.userId, engine: song.engine, providerTaskId: song.providerTaskId } }
    })

    if (result.outcome !== 'applied') {
      const reply = OUTCOME_RESPONSES[result.outcome]
      return NextResponse.json({ ...reply.body, ...(result.outcome === 'replay' ? { result: finalStatus } : {}) }, { status: reply.status })
    }

    const song = result.song
    const task = await getLatestTaskForSong(song.id).catch(() => undefined)
    const fallbackProvider: MusicProviderId = song.engine === 'local' ? 'local' : resolveActiveProvider(process.env).id
    const provider = (task?.provider ?? fallbackProvider) as MusicProviderId

    try {
      await settleTasksForSong(song.id, finalStatus === 'ready' ? 'completed' : 'failed', {
        audioUrl: audioUrl ?? undefined,
        error: finalStatus === 'error' ? errorMsg || undefined : undefined,
      })
    } catch (error) {
      console.error('[callback] no se pudo actualizar music_tasks', error instanceof Error ? error.message : String(error))
    }

    if (finalStatus === 'ready' && audioUrl) {
      await settleProviderAudio({ userId: song.userId, songId: song.id, provider, model: task?.model ?? null, audioUrl, taskId })
    } else if (finalStatus === 'error') {
      try {
        await refundFailedGenerationOnce(song.id, song.userId, song.engine === 'local' ? 'local' : 'provider')
      } catch (error) {
        console.error('[callback] no se pudo devolver el cupo', error instanceof Error ? error.message : String(error))
      }
    }
    return NextResponse.json({ received: true, result: finalStatus })
  } catch (error) {
    console.error('[callback] Neon update failed', error)
    return NextResponse.json({ error: 'No se pudo registrar el resultado.', code: 'update_failed' }, { status: 500 })
  }
}
