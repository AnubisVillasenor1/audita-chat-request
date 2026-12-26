import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { isAdminUser } from '@/lib/admin-access'
import { getAppUrl } from '@/lib/app-url'
import { signCallbackUrl } from '@/lib/callback-signature'
import { db } from '@/lib/db'
import { generationCallbackTickets, songs } from '@/lib/db/schema'
import { refundGenerationQuota, reserveGenerationQuota } from '@/lib/generation-quota'
import { MUSIC_PROVIDER_CAPABILITIES } from '@/lib/music/capabilities'
import { getMusicProvider } from '@/lib/music/providers'
import { isNotConfigured } from '@/lib/music/providers/errors'
import { recordStoredOriginal, refundFailedGenerationOnce } from '@/lib/music/settlement'
import { createTask, getLatestTaskForSong, listTasksForSong } from '@/lib/music/task-store'
import { enforcePolicy } from '@/lib/rate-limit'

export const runtime = 'nodejs'

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const
const MAX_ATTEMPTS_DEFAULT = 3

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

/**
 * Reintento explícito de una generación con proveedor que terminó en error.
 *
 * El estado del intento anterior ya vive en `music_tasks` (no en memoria), así
 * que el reintento funciona aunque lo atienda otra instancia. Cada intento
 * reserva cupo de nuevo y queda acotado por `max_attempts`; si el proveedor
 * vuelve a fallar, la devolución es idempotente por canción/intento.
 */
export async function POST(request: Request, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para reintentar.', code: 'unauthorized' }, { status: 401 })

  const rateLimited = await enforcePolicy(
    request,
    'task.retry',
    'Demasiados reintentos seguidos. Espera un minuto antes de intentarlo otra vez.',
    PRIVATE_HEADERS,
    user.id,
  )
  if (rateLimited) return rateLimited

  const { taskId } = await params
  const id = typeof taskId === 'string' ? taskId.trim() : ''
  if (!id || id.length > 200) return NextResponse.json({ error: 'Identificador de tarea inválido.', code: 'invalid_request' }, { status: 400 })

  const [song] = await db
    .select({
      id: songs.id,
      title: songs.title,
      prompt: songs.prompt,
      lyrics: songs.lyrics,
      genre: songs.genre,
      engine: songs.engine,
      status: songs.status,
      providerTaskId: songs.providerTaskId,
    })
    .from(songs)
    .where(and(eq(songs.providerTaskId, id.slice(0, 120)), eq(songs.userId, user.id)))
    .limit(1)

  if (!song) return NextResponse.json({ error: 'Tarea no encontrada.', code: 'not_found' }, { status: 404 })
  if (song.engine !== 'provider') {
    return NextResponse.json({ error: 'Las canciones del motor local se reintentan desde el estudio.', code: 'retry_not_supported' }, { status: 409 })
  }
  if (song.status !== 'error') {
    return NextResponse.json({ error: 'Sólo se reintenta una generación que terminó en error.', code: 'invalid_state' }, { status: 409 })
  }
  const songId = String(song.id)

  const previousTasks = await listTasksForSong(songId, user.id)
  const previous = previousTasks[0] ?? (await getLatestTaskForSong(songId, user.id))
  const maxAttempts = previous?.maxAttempts ?? MAX_ATTEMPTS_DEFAULT
  if (previousTasks.length >= maxAttempts) {
    return NextResponse.json(
      { error: 'Esta canción alcanzó el máximo de intentos. Créala de nuevo si quieres volver a probar.', code: 'retry_limit_reached', maxAttempts },
      { status: 429, headers: PRIVATE_HEADERS },
    )
  }

  let provider
  try {
    provider = getMusicProvider()
  } catch (error) {
    if (isNotConfigured(error)) return NextResponse.json({ error: 'El estudio con voces no está configurado.', code: 'not_configured' }, { status: 503 })
    throw error
  }

  const hasPrevious = previousTasks.length > 0 || Boolean(previous)
  if (!hasPrevious) {
    return NextResponse.json({ error: 'No hay registro persistente de esta tarea para reintentarla.', code: 'task_history_missing' }, { status: 409 })
  }

  const taskRequest = {
    prompt: previous?.request?.prompt ?? song.prompt,
    lyrics: previous?.request?.lyrics ?? song.lyrics ?? undefined,
    instrumental: previous?.request?.instrumental ?? false,
    duration: clamp(previous?.request?.duration, 5, 120, 30),
    title: previous?.request?.title ?? song.title,
    genre: previous?.request?.genre ?? song.genre ?? undefined,
  }

  const isAdmin = isAdminUser(user as { role?: unknown })
  if (!isAdmin) {
    try {
      const quota = await reserveGenerationQuota(user.id, 'provider')
      if (!quota.allowed) return NextResponse.json({ error: quota.reason ?? 'Sin cupo disponible para reintentar.', code: 'quota_exceeded' }, { status: 402 })
    } catch (error) {
      console.error('[retry] no se pudo reservar cupo', error instanceof Error ? error.message : String(error))
      return NextResponse.json({ error: 'No pudimos comprobar tu cupo. Reintenta en un momento.', code: 'quota_unavailable' }, { status: 503 })
    }
  }

  // El nuevo intento puede devolver cupo una vez más si vuelve a fallar.
  await db.update(songs).set({ quotaRefundedAt: null, error: null, updatedAt: new Date() }).where(and(eq(songs.id, songId), eq(songs.userId, user.id)))

  const refundAttempt = async () => {
    try {
      const refunded = await refundFailedGenerationOnce(songId, user.id, 'provider')
      if (!refunded && !isAdmin) await refundGenerationQuota(user.id, 'provider')
    } catch (error) {
      console.error('[retry] no se pudo devolver el cupo', error instanceof Error ? error.message : String(error))
    }
  }

  const needsCallback = MUSIC_PROVIDER_CAPABILITIES[provider.id].operations.callback
  let callbackUrl: string | undefined
  if (needsCallback) {
    const base = getAppUrl(request)
    const signature = base ? await signCallbackUrl(songId) : null
    if (!base || !signature) {
      await refundAttempt()
      return NextResponse.json({ error: 'El retorno del proveedor no está configurado.', code: 'callback_not_configured' }, { status: 503 })
    }
    const callbackQuery = new URLSearchParams({ songId: songId, sig: signature.signature, exp: String(signature.expiresAt), nonce: signature.nonce })
    callbackUrl = provider.id === 'suno' ? `${base}/api/generate/callback?${callbackQuery.toString()}` : `${base}/api/callback?${callbackQuery.toString()}`
    try {
      await db.insert(generationCallbackTickets).values({ nonce: signature.nonce, songId: song.id, expiresAt: new Date(signature.expiresAt * 1000) })
    } catch (error) {
      console.error('[retry] no se pudo preparar el ticket de callback', error)
      await refundAttempt()
      return NextResponse.json({ error: 'No se pudo preparar el retorno del proveedor.', code: 'callback_not_configured' }, { status: 503 })
    }
  }

  try {
    const result = await provider.generate({ ...taskRequest, callbackUrl, ownerId: user.id })
    const attempts = previousTasks.length + 1
    try {
      await createTask({
        taskId: result.taskId,
        songId,
        userId: user.id,
        provider: result.provider,
        model: result.model,
        request: taskRequest,
        status: result.audioUrl ? 'completed' : 'queued',
        attempts,
        maxAttempts,
      })
    } catch (error) {
      console.error('[retry] no se pudo persistir el nuevo intento', error instanceof Error ? error.message : String(error))
      await db.update(songs).set({ status: 'error', error: 'No se pudo registrar el reintento.', updatedAt: new Date() }).where(and(eq(songs.id, songId), eq(songs.userId, user.id)))
      await refundAttempt()
      return NextResponse.json({ error: 'No se pudo registrar el reintento.', code: 'persistence_error' }, { status: 503 })
    }

    if (result.audioUrl) {
      await db.update(songs).set({ status: 'ready', audioUrl: result.audioUrl, storagePath: result.storagePath ?? null, providerTaskId: result.taskId.slice(0, 120), error: null, updatedAt: new Date() }).where(and(eq(songs.id, songId), eq(songs.userId, user.id)))
      if (result.storagePath) {
        await recordStoredOriginal({ userId: user.id, songId, provider: result.provider, model: result.model ?? null, storagePath: result.storagePath, source: 'provider-api', metadata: { taskId: result.taskId, attempt: attempts, mode: 'synchronous' } })
      }
      return NextResponse.json({ songId, taskId: result.taskId, status: 'completed', attempts, maxAttempts, provider: result.provider }, { headers: PRIVATE_HEADERS })
    }

    await db.update(songs).set({ status: 'generating', providerTaskId: result.taskId.slice(0, 120), error: null, updatedAt: new Date() }).where(and(eq(songs.id, songId), eq(songs.userId, user.id)))
    return NextResponse.json({ songId, taskId: result.taskId, status: 'queued', attempts, maxAttempts, provider: result.provider }, { status: 202, headers: PRIVATE_HEADERS })
  } catch (error) {
    if (isNotConfigured(error)) {
      await refundAttempt()
      return NextResponse.json({ error: 'El proveedor musical no está configurado.', code: 'not_configured' }, { status: 503 })
    }
    console.error('[retry] el proveedor falló', error instanceof Error ? error.message : String(error))
    await db.update(songs).set({ status: 'error', error: 'El proveedor no respondió en el reintento.', updatedAt: new Date() }).where(and(eq(songs.id, songId), eq(songs.userId, user.id)))
    await refundAttempt()
    return NextResponse.json({ error: 'El proveedor no respondió. El cupo del intento fue devuelto.', code: 'provider_unreachable' }, { status: 502 })
  }
}
