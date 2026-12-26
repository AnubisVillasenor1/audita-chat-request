import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { generationCallbackTickets, songs } from '@/lib/db/schema'
import { reserveGenerationQuota, refundGenerationQuota, refundGenerationQuotaOnce } from '@/lib/generation-quota'
import { isAdminUser } from '@/lib/admin-access'
import { getAppUrl } from '@/lib/app-url'
import { signCallbackUrl } from '@/lib/callback-signature'
import { COURSE_LESSONS } from '@/lib/course'
import { MUSIC_PROVIDER_CAPABILITIES } from '@/lib/music/capabilities'
import { recordStoredOriginal } from '@/lib/music/settlement'
import { createTask, setTaskStatus } from '@/lib/music/task-store'
import { getMusicProvider } from '@/lib/music/providers'
import { isNotConfigured } from '@/lib/music/providers/errors'

export const runtime = 'nodejs'
const LOCAL_SEED_SALT = 'play-and-go-local-v1'

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

export async function POST(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para crear música.', code: 'unauthorized' }, { status: 401 })
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const title = text(body?.title, 80)
  const prompt = text(body?.prompt, 2000)
  if (!title || !prompt) return NextResponse.json({ error: 'Completa el título y la dirección musical.', code: 'invalid_request' }, { status: 400 })

  const engine = body?.engine === 'provider' ? 'provider' : 'local'
  const genre = text(body?.genre, 60)
  const lyrics = text(body?.lyrics, 4000)
  const tempo = clamp(body?.tempo, 40, 200, 0) || null
  const vocalStyle = text(body?.vocalStyle, 120)
  const instrumentation = text(body?.instrumentation, 240)
  const lessonId = text(body?.lessonId, 64)
  const validLessonId = lessonId && COURSE_LESSONS.some((lesson) => lesson.id === lessonId) ? lessonId : null
  const isAdmin = isAdminUser(user)

  let quota = { allowed: true, limit: 999999, used: 0, reason: null as string | null }
  if (!isAdmin) {
    try {
      quota = await reserveGenerationQuota(user.id, engine)
    } catch (error) {
      console.error('[generate] quota reservation failed', error)
      return NextResponse.json({ error: 'No pudimos comprobar tu cupo. Reintenta en un momento.', code: 'quota_unavailable' }, { status: 503 })
    }
    if (!quota.allowed) return NextResponse.json({ error: quota.reason ?? 'Sin cupo disponible.', code: 'quota_exceeded', limit: quota.limit, used: quota.used }, { status: 402 })
  }

  let song: typeof songs.$inferSelect | undefined
  try {
    ;[song] = await db.insert(songs).values({ userId: user.id, title, prompt, genre, tempo, vocalStyle, instrumentation, lyrics, engine, lessonId: validLessonId, status: 'queued' }).returning()
  } catch (error) {
    console.error('[generate] song insert failed', error)
  }
  if (!song) {
    if (!isAdmin) await refundGenerationQuota(user.id, engine)
    return NextResponse.json({ error: 'No se pudo guardar tu proyecto. El cupo no se descontó.', code: 'storage_error' }, { status: 503 })
  }
  const songId = String(song.id)

  if (engine === 'local') {
    return NextResponse.json({ song, render: { engine: 'local' as const, prompt, seed: `${LOCAL_SEED_SALT}:${song.id}`, genreId: text(body?.genreId, 40) ?? undefined, bpm: tempo ?? undefined, title }, message: 'Receta lista. El navegador renderiza y guarda tu canción.', quota: { limit: quota.limit, used: quota.used } })
  }

  const failSong = async (message: string) => {
    await db.update(songs).set({ status: 'error', error: message, updatedAt: new Date() }).where(and(eq(songs.id, songId), eq(songs.userId, user.id)))
  }
  // La devolución se ata al intento (`quota_refunded_at`): un fallo repetido no devuelve dos cupos.
  const failAndRefund = async (message: string) => {
    if (!isAdmin) {
      try {
        const refunded = await refundGenerationQuotaOnce(songId, user.id, 'provider')
        if (!refunded) console.warn('[generate] cupo ya devuelto para este intento', { songId })
      } catch (error) {
        console.error('[generate] no se pudo devolver el cupo', error instanceof Error ? error.message : String(error))
      }
    }
    await failSong(message)
  }
  const notConfiguredResponse = () => NextResponse.json({ error: 'El estudio con voces no está disponible ahora. Puedes crear con el motor local gratis.', code: 'not_configured', fallback: 'local' }, { status: 503 })

  let provider
  try {
    provider = getMusicProvider()
  } catch (error) {
    if (isNotConfigured(error)) {
      await failAndRefund('Proveedor musical no configurado.')
      return notConfiguredResponse()
    }
    throw error
  }

  const duration = clamp(body?.duration, 5, 120, 30)
  const instrumental = body?.instrumental === true
  const needsCallback = MUSIC_PROVIDER_CAPABILITIES[provider.id].operations.callback
  let callbackUrl: string | undefined

  if (needsCallback) {
    const base = getAppUrl(request)
    if (!base) {
      await failAndRefund('El retorno del proveedor no está configurado.')
      return notConfiguredResponse()
    }
    const signature = await signCallbackUrl(songId)
    if (!signature) {
      await failAndRefund('El retorno del proveedor no está configurado.')
      return notConfiguredResponse()
    }
    const callbackQuery = new URLSearchParams({ songId: songId, sig: signature.signature, exp: String(signature.expiresAt), nonce: signature.nonce })
    callbackUrl = provider.id === 'suno' ? `${base}/api/generate/callback?${callbackQuery.toString()}` : `${base}/api/callback?${callbackQuery.toString()}`
    try {
      await db.insert(generationCallbackTickets).values({ nonce: signature.nonce, songId: song.id, expiresAt: new Date(signature.expiresAt * 1000) })
    } catch (error) {
      console.error('[generate] callback ticket insert failed', error)
      await failAndRefund('El retorno del proveedor no está configurado.')
      return NextResponse.json({ error: 'No se pudo preparar el retorno del proveedor.', code: 'callback_not_configured', fallback: 'local' }, { status: 503 })
    }
  }

  const taskRequest = { prompt, lyrics: lyrics ?? undefined, instrumental, duration, title, genre: genre ?? undefined }

  try {
    const result = await provider.generate({ ...taskRequest, callbackUrl, ownerId: user.id })
    const syncAudio = Boolean(result.audioUrl)

    try {
      await createTask({
        taskId: result.taskId,
        songId,
        userId: user.id,
        provider: result.provider,
        model: result.model,
        request: taskRequest,
        status: syncAudio ? 'completed' : 'queued',
      })
    } catch (error) {
      console.error('[generate] task persistence failed', error)
      await failAndRefund('No se pudo registrar la tarea del proveedor.')
      return NextResponse.json({ error: 'No se pudo registrar la tarea. Tu cupo fue devuelto.', code: 'persistence_error', fallback: 'local' }, { status: 503 })
    }

    if (result.audioUrl) {
      await db.update(songs).set({ status: 'ready', audioUrl: result.audioUrl, storagePath: result.storagePath ?? null, providerTaskId: result.taskId.slice(0, 120), updatedAt: new Date() }).where(and(eq(songs.id, songId), eq(songs.userId, user.id)))
      await setTaskStatus(result.taskId, 'completed', { audioUrl: result.audioUrl, storagePath: result.storagePath, model: result.model })
      if (result.storagePath) {
        await recordStoredOriginal({
          userId: user.id,
          songId,
          provider: result.provider,
          model: result.model ?? null,
          storagePath: result.storagePath,
          source: 'provider-api',
          metadata: { taskId: result.taskId, mode: 'synchronous' },
        })
      }
      return NextResponse.json({ song, taskId: result.taskId, data: { taskId: result.taskId }, provider: result.provider, model: result.model, status: 'completed', quota: { limit: quota.limit, used: quota.used } })
    }
    await db.update(songs).set({ status: 'generating', providerTaskId: result.taskId.slice(0, 120), updatedAt: new Date() }).where(and(eq(songs.id, songId), eq(songs.userId, user.id), eq(songs.status, 'queued')))
    return NextResponse.json({ song, taskId: result.taskId, data: { taskId: result.taskId }, provider: result.provider, model: result.model, quota: { limit: quota.limit, used: quota.used } })
  } catch (error) {
    if (isNotConfigured(error)) {
      await failAndRefund('Proveedor musical no configurado.')
      return notConfiguredResponse()
    }
    console.error('[generate] provider request failed', { message: error instanceof Error ? error.message : String(error), provider: provider.id })
    await failAndRefund('El proveedor musical no respondió.')
    return NextResponse.json({ song, error: 'El proveedor musical no respondió. Tu proyecto quedó guardado para reintentar.', code: 'provider_unreachable' }, { status: 502 })
  }
}
