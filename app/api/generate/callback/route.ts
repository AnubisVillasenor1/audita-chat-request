import { and, eq, gt, inArray, isNull } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { verifyCallbackSignature } from '@/lib/callback-signature'
import { db } from '@/lib/db'
import { generationCallbackTickets, songs } from '@/lib/db/schema'
import { refundFailedGenerationOnce, settleProviderAudio } from '@/lib/music/settlement'
import { getLatestTaskForSong, settleTasksForSong } from '@/lib/music/task-store'

export const runtime = 'nodejs'

type CallbackSong = { id: string; userId: string; engine: string }
type CallbackOutcome =
  | { outcome: 'applied'; song: CallbackSong }
  | { outcome: 'replay' | 'not_found' | 'invalid_state' | 'invalid_ticket' }

function readStatus(payload: Record<string, unknown>): 'ready' | 'error' | 'pending' {
  const raw = String(payload.status ?? payload.state ?? payload.taskStatus ?? '').toLowerCase()
  if (['error', 'failed', 'fail'].includes(raw)) return 'error'
  if (['success', 'complete', 'completed', 'succeeded', 'end', 'ready'].includes(raw)) return 'ready'
  return 'pending'
}

function readAudio(payload: Record<string, unknown>): { url: string | null; duration: number | null } {
  const data = payload.data && typeof payload.data === 'object' ? payload.data as Record<string, unknown> : payload
  const candidates = [data.audio_url, data.audioUrl, payload.audio_url, payload.audioUrl]
  const url = candidates.find((value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value)) ?? null
  const duration = Number(data.duration ?? payload.duration ?? data.durationSeconds ?? NaN)
  return { url, duration: Number.isFinite(duration) && duration > 0 && duration < 3600 ? duration : null }
}

export async function POST(request: Request) {
  const url = new URL(request.url)
  const songId = url.searchParams.get('songId') ?? url.searchParams.get('id')
  const signature = url.searchParams.get('sig')
  const expiresAt = url.searchParams.get('exp')
  const nonce = url.searchParams.get('nonce')
  if (!songId || !/^[0-9a-f-]{36}$/i.test(songId) || !nonce) return NextResponse.json({ error: 'Falta el identificador de canción.', code: 'invalid_request' }, { status: 400 })
  const signatureReason = await verifyCallbackSignature(songId, signature, expiresAt, nonce)
  if (signatureReason !== 'ok') {
    console.warn('[callback] firma rechazada', { songId, reason: signatureReason, event: 'callback_signature_rejected' })
    return NextResponse.json({ error: 'Firma del callback inválida o expirada.', code: signatureReason === 'expired' ? 'signature_expired' : 'signature_invalid' }, { status: 401 })
  }
  const payload = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return NextResponse.json({ error: 'El cuerpo del callback no es JSON válido.', code: 'invalid_request' }, { status: 400 })
  const status = readStatus(payload)
  if (status === 'pending') return NextResponse.json({ received: true, ignored: 'pending' })
  const { url: audioUrl, duration } = readAudio(payload)
  const finalStatus = status === 'ready' && audioUrl ? 'ready' : 'error'
  const message = (
    status === 'ready' && !audioUrl
      ? 'El proveedor dio la tarea por terminada sin audio.'
      : String(typeof payload.error === 'object' && payload.error ? (payload.error as Record<string, unknown>).message ?? '' : payload.errorMsg ?? payload.error ?? '')
  ).slice(0, 500)

  try {
    const result = await db.transaction(async (tx): Promise<CallbackOutcome> => {
      const ticket = await tx.update(generationCallbackTickets).set({ consumedAt: new Date() }).where(and(eq(generationCallbackTickets.nonce, nonce), eq(generationCallbackTickets.songId, songId), gt(generationCallbackTickets.expiresAt, new Date()), isNull(generationCallbackTickets.consumedAt))).returning({ nonce: generationCallbackTickets.nonce })
      if (!ticket.length) {
        const [existing] = await tx.select({ status: songs.status }).from(songs).where(eq(songs.id, songId)).limit(1)
        if (!existing) return { outcome: 'not_found' }
        return { outcome: ['ready', 'error'].includes(existing.status) ? 'replay' : 'invalid_ticket' }
      }
      const [song] = await tx.select({ id: songs.id, userId: songs.userId, engine: songs.engine }).from(songs).where(eq(songs.id, songId)).limit(1)
      if (!song) return { outcome: 'not_found' }
      const updated = await tx.update(songs).set({ status: finalStatus, audioUrl: finalStatus === 'ready' ? audioUrl : null, durationSeconds: finalStatus === 'ready' && duration ? String(duration) : null, error: finalStatus === 'error' ? (message || 'El proveedor no pudo completar la tarea.') : null, updatedAt: new Date() }).where(and(eq(songs.id, songId), inArray(songs.status, ['queued', 'generating']))).returning({ id: songs.id })
      if (updated.length) return { outcome: 'applied', song }
      const [current] = await tx.select({ status: songs.status }).from(songs).where(eq(songs.id, songId)).limit(1)
      return { outcome: current && ['ready', 'error'].includes(current.status) ? 'replay' : 'invalid_state' }
    })

    if (result.outcome === 'applied') {
      const song = result.song
      const task = await getLatestTaskForSong(song.id).catch(() => undefined)
      try {
        await settleTasksForSong(song.id, finalStatus === 'ready' ? 'completed' : 'failed', {
          audioUrl: audioUrl ?? undefined,
          error: finalStatus === 'error' ? message || undefined : undefined,
        })
      } catch (error) {
        console.error('[callback] no se pudo actualizar music_tasks', error instanceof Error ? error.message : String(error))
      }
      if (finalStatus === 'ready' && audioUrl) {
        await settleProviderAudio({ userId: song.userId, songId: song.id, provider: 'suno', model: task?.model ?? null, audioUrl })
      } else if (finalStatus === 'error') {
        try {
          await refundFailedGenerationOnce(song.id, song.userId, song.engine === 'local' ? 'local' : 'provider')
        } catch (error) {
          console.error('[callback] no se pudo devolver el cupo', error instanceof Error ? error.message : String(error))
        }
      }
      return NextResponse.json({ received: true, result: finalStatus })
    }
    if (result.outcome === 'replay') return NextResponse.json({ received: true, result: finalStatus, duplicate: true })
    if (result.outcome === 'not_found') return NextResponse.json({ error: 'Canción no encontrada.', code: 'not_found' }, { status: 404 })
    return NextResponse.json({ error: 'El ticket del callback es inválido o ya no está disponible.', code: 'invalid_ticket' }, { status: 401 })
  } catch (error) {
    console.error('[callback] Neon update failed', error)
    return NextResponse.json({ error: 'No se pudo registrar el resultado.', code: 'update_failed' }, { status: 500 })
  }
}
