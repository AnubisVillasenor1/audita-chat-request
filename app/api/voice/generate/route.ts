import { createHash, randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { generateSpeech, gateway } from 'ai'
import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { voiceGenerations, voiceProfiles } from '@/lib/db/schema'
import { storePrivateAudio, deletePrivateAudio } from '@/lib/storage'
import { enforcePolicy } from '@/lib/rate-limit'
import { authorizeFeatureForUser, featureGateMessage } from '@/lib/licensing/feature-gate'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MAX_AUDIO_BYTES = 20_000_000
const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

export async function POST(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para generar voz.' }, { status: 401 })
  const limited = await enforcePolicy(request, 'tts', 'Has generado varias voces recientemente. Espera un momento.', {}, user.id)
  if (limited) return limited
  const rawLength = Number(request.headers.get('content-length') ?? 0)
  if (rawLength > 16_000) return NextResponse.json({ error: 'La solicitud es demasiado grande.' }, { status: 413 })
  const input: unknown = await request.json().catch(() => null)
  if (!isRecord(input)) return NextResponse.json({ error: 'Solicitud inválida.' }, { status: 400 })

  const profileId = typeof input.voiceProfileId === 'string' ? input.voiceProfileId : ''
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  const language = input.language === 'en-US' ? 'en-US' : input.language === 'es-MX' ? 'es-MX' : null
  const speed = typeof input.speed === 'number' && Number.isFinite(input.speed) ? input.speed : 1
  const idempotencyKey = request.headers.get('Idempotency-Key')?.trim() ?? ''
  if (!TASK_ID.test(profileId) || text.length < 3 || text.length > 900 || !language || speed < 0.5 || speed > 2) return NextResponse.json({ error: 'Revisa el perfil, el texto, el idioma y la velocidad.' }, { status: 400 })
  if (!TASK_ID.test(idempotencyKey)) return NextResponse.json({ error: 'Envía una clave Idempotency-Key UUID para evitar duplicados.' }, { status: 400 })

  let activeTaskId: string | null = null
  try {
    const [existing] = await db.select().from(voiceGenerations).where(and(eq(voiceGenerations.userId, user.id), eq(voiceGenerations.idempotencyKey, idempotencyKey))).limit(1)
    if (existing) return NextResponse.json({ taskId: existing.taskId, status: existing.status, progress: existing.progress, statusUrl: `/api/voice/generate/${existing.taskId}`, audioUrl: existing.status === 'completed' && existing.audioObjectKey ? `/api/voice/generate/${existing.taskId}/audio` : undefined, contentHash: existing.contentHash ?? undefined, engine: (existing.parameters as { engine?: string } | null)?.engine }, { status: existing.status === 'completed' ? 200 : 202, headers: { 'Cache-Control': 'private, no-store' } })

    const [profile] = await db.select({ id: voiceProfiles.id, baseVoiceId: voiceProfiles.baseVoiceId, language: voiceProfiles.language, isConsented: voiceProfiles.isConsented, status: voiceProfiles.status }).from(voiceProfiles).where(and(eq(voiceProfiles.id, profileId), eq(voiceProfiles.userId, user.id))).limit(1)
    if (!profile || !profile.isConsented || profile.status !== 'active') return NextResponse.json({ error: 'El perfil no está activo o el consentimiento fue revocado.' }, { status: 403 })
    if (profile.language !== language) return NextResponse.json({ error: 'Elige el idioma configurado en el perfil de voz.' }, { status: 400 })

    const authorization = await authorizeFeatureForUser(user.id, 'voice_identity', { consume: true, jobId: idempotencyKey })
    if (!authorization.ok) return NextResponse.json({ error: featureGateMessage(authorization.code), code: authorization.code }, { status: authorization.status })

    const taskId = randomUUID()
    activeTaskId = taskId
    await db.insert(voiceGenerations).values({ taskId, voiceProfileId: profile.id, userId: user.id, text, language, parameters: { engine: 'kokoro', speed }, idempotencyKey, status: 'processing', progress: 10 })

    let audio: Buffer
    let audioMimeType: 'audio/wav' | 'audio/mpeg'
    let engine: 'kokoro' | 'vercel-gateway-fallback'
    try {
      const voiceServiceUrl = process.env.VOICE_IDENTITY_URL?.trim()
      const internalToken = process.env.AUDIOCORE_INTERNAL_TOKEN?.trim()
      if (!voiceServiceUrl || !internalToken) throw new Error('local_voice_not_configured')
      const response = await fetch(new URL('/v1/speak', voiceServiceUrl), { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-internal-token': internalToken }, body: JSON.stringify({ text, language, speed, voice: profile.baseVoiceId }), signal: AbortSignal.timeout(50_000), cache: 'no-store' })
      const contentLength = Number(response.headers.get('content-length') ?? 0)
      if (!response.ok || contentLength > MAX_AUDIO_BYTES || !response.headers.get('content-type')?.toLowerCase().includes('audio/wav')) throw new Error('voice_service_unavailable')
      audio = Buffer.from(await response.arrayBuffer())
      audioMimeType = 'audio/wav'
      engine = 'kokoro'
    } catch {
      const fallback = await generateSpeech({ model: gateway.speech('elevenlabs/eleven-flash-v2.5'), text, voice: 'Rachel', language: language === 'es-MX' ? 'es' : 'en', outputFormat: 'mp3', maxRetries: 1 })
      audio = Buffer.from(fallback.audio.uint8Array)
      audioMimeType = 'audio/mpeg'
      engine = 'vercel-gateway-fallback'
    }
    if (!audio.length || audio.length > MAX_AUDIO_BYTES) throw new Error('invalid_audio_size')
    const [currentProfile] = await db.select({ isConsented: voiceProfiles.isConsented, status: voiceProfiles.status }).from(voiceProfiles).where(and(eq(voiceProfiles.id, profile.id), eq(voiceProfiles.userId, user.id))).limit(1)
    if (!currentProfile?.isConsented || currentProfile.status !== 'active') {
      await db.update(voiceGenerations).set({ status: 'cancelled', progress: 0, errorMessage: 'consent_revoked' }).where(and(eq(voiceGenerations.taskId, taskId), eq(voiceGenerations.userId, user.id), eq(voiceGenerations.status, 'processing')))
      return NextResponse.json({ error: 'El consentimiento fue revocado durante la generación.' }, { status: 403 })
    }

    const extension = audioMimeType === 'audio/wav' ? 'wav' : 'mp3'
    const objectKey = `${user.id}/voice/${taskId}.${extension}`
    await storePrivateAudio(user.id, objectKey, audio, audioMimeType)
    const contentHash = createHash('sha256').update(audio).digest('hex')
    const updated = await db.update(voiceGenerations).set({ status: 'completed', progress: 100, parameters: { engine, speed }, audioBucket: 'song-audio', audioObjectKey: objectKey, audioMimeType, byteSize: audio.length, contentHash, completedAt: new Date() }).where(and(eq(voiceGenerations.taskId, taskId), eq(voiceGenerations.userId, user.id), eq(voiceGenerations.status, 'processing'))).returning({ taskId: voiceGenerations.taskId })
    if (!updated.length) {
      await deletePrivateAudio(user.id, objectKey)
      throw new Error('voice_persistence_unavailable')
    }
    return NextResponse.json({ taskId, status: 'completed', progress: 100, engine, audioUrl: `/api/voice/generate/${taskId}/audio`, contentHash }, { status: 201, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    const [raced] = await db.select().from(voiceGenerations).where(and(eq(voiceGenerations.userId, user.id), eq(voiceGenerations.idempotencyKey, idempotencyKey))).limit(1).catch(() => [])
    if (raced && raced.taskId !== activeTaskId) return NextResponse.json({ taskId: raced.taskId, status: raced.status, progress: raced.progress, statusUrl: `/api/voice/generate/${raced.taskId}`, audioUrl: raced.status === 'completed' && raced.audioObjectKey ? `/api/voice/generate/${raced.taskId}/audio` : undefined, contentHash: raced.contentHash ?? undefined, engine: (raced.parameters as { engine?: string } | null)?.engine }, { status: raced.status === 'completed' ? 200 : 202, headers: { 'Cache-Control': 'private, no-store' } })
    if (activeTaskId) {
      await db.update(voiceGenerations).set({ status: 'failed', progress: 0, errorMessage: 'voice_generation_failed' }).where(and(eq(voiceGenerations.taskId, activeTaskId), eq(voiceGenerations.userId, user.id), eq(voiceGenerations.status, 'processing'))).catch((persistenceError) => console.error('[voice-generation] failed-task update failed', persistenceError))
    }
    console.error('[voice-generation] generation failed', error)
    return NextResponse.json({ error: 'No se pudo generar el audio. Intenta de nuevo con una clave nueva.' }, { status: 502 })
  }
}
