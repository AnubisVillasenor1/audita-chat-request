import { and, desc, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { voiceConsents, voiceGenerations, voiceProfiles } from '@/lib/db/schema'
import { deletePrivateAudio } from '@/lib/storage'
import { enforcePolicy } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const CONSENT_VERSION = 'tamv-voice-identity-2026-11-v1'
const CONSENT_TEXT = 'Acepto utilizar únicamente el preset de voz sintética configurado por el servicio. Entiendo que esta versión no clona voces a partir de muestras ni permite imitar a terceros. Usaré el resultado de forma responsable y respetaré los derechos de otras personas.'
const PROFILE_FIELDS = { id: voiceProfiles.id, name: voiceProfiles.name, description: voiceProfiles.description, language: voiceProfiles.language, baseVoiceId: voiceProfiles.baseVoiceId, isConsented: voiceProfiles.isConsented, status: voiceProfiles.status, createdAt: voiceProfiles.createdAt }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function serializeProfile(profile: {
  id: string
  name: string
  description: string | null
  language: string
  baseVoiceId: string
  isConsented: boolean
  status: string
  createdAt: Date
}) {
  return { id: profile.id, name: profile.name, description: profile.description, language: profile.language, base_voice_id: profile.baseVoiceId, is_consented: profile.isConsented, status: profile.status, created_at: profile.createdAt.toISOString() }
}

export async function GET(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para ver tus perfiles de voz.' }, { status: 401 })
  try {
    const profiles = await db.select(PROFILE_FIELDS).from(voiceProfiles).where(eq(voiceProfiles.userId, user.id)).orderBy(desc(voiceProfiles.createdAt)).limit(20)
    return NextResponse.json({ profiles: profiles.map(serializeProfile) }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[voice-profiles] Neon read failed', error)
    return NextResponse.json({ error: 'No se pudieron cargar los perfiles de voz.' }, { status: 503 })
  }
}

export async function POST(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para crear un perfil de voz.' }, { status: 401 })
  const limited = await enforcePolicy(request, 'tts', 'Has creado varios perfiles recientemente. Espera un momento.', {}, user.id)
  if (limited) return limited
  const rawLength = Number(request.headers.get('content-length') ?? 0)
  if (rawLength > 8_000) return NextResponse.json({ error: 'La solicitud es demasiado grande.' }, { status: 413 })
  const input: unknown = await request.json().catch(() => null)
  if (!isRecord(input)) return NextResponse.json({ error: 'Solicitud inválida.' }, { status: 400 })
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  const description = typeof input.description === 'string' ? input.description.trim() : ''
  const language = input.language === 'en-US' ? 'en-US' : input.language === 'es-MX' ? 'es-MX' : null
  if (name.length < 2 || name.length > 80 || description.length > 300 || !language) return NextResponse.json({ error: 'Revisa el nombre, la descripción y el idioma del perfil.' }, { status: 400 })
  if (input.consentAccepted !== true) return NextResponse.json({ error: 'Debes aceptar el uso responsable del preset sintético.' }, { status: 400 })
  const baseVoiceId = (language === 'en-US' ? process.env.KOKORO_VOICE_ID_EN : process.env.KOKORO_VOICE_ID)?.trim()
  if (!baseVoiceId) return NextResponse.json({ error: `No hay un preset Kokoro configurado para ${language}.` }, { status: 503 })

  try {
    const [duplicate] = await db.select({ id: voiceProfiles.id }).from(voiceProfiles).where(and(eq(voiceProfiles.userId, user.id), eq(voiceProfiles.name, name), eq(voiceProfiles.status, 'active'))).limit(1)
    if (duplicate) return NextResponse.json({ error: 'Ya tienes un perfil con ese nombre.' }, { status: 409 })
    const profile = await db.transaction(async (tx) => {
      const [created] = await tx.insert(voiceProfiles).values({ userId: user.id, name, description: description || null, language, baseVoiceId, characteristics: { speed: 1, engine: 'kokoro' }, isConsented: true, consentVersion: CONSENT_VERSION, consentedAt: new Date(), status: 'active' }).returning(PROFILE_FIELDS)
      if (!created) throw new Error('Voice profile insert returned no row')
      await tx.insert(voiceConsents).values({ userId: user.id, voiceProfileId: created.id, consentType: 'synthetic_preset_use', consentText: CONSENT_TEXT, consentVersion: CONSENT_VERSION })
      return created
    })
    return NextResponse.json({ profile: serializeProfile(profile) }, { status: 201, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[voice-profiles] Neon insert failed', error)
    return NextResponse.json({ error: 'No se pudo guardar el perfil de voz.' }, { status: 503 })
  }
}

export async function PATCH(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para revocar el consentimiento.' }, { status: 401 })
  const limited = await enforcePolicy(request, 'tts', 'Espera un momento antes de revocar otro perfil.', {}, user.id)
  if (limited) return limited
  const input: unknown = await request.json().catch(() => null)
  const profileId = isRecord(input) && typeof input.profileId === 'string' ? input.profileId : ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(profileId)) return NextResponse.json({ error: 'Perfil de voz inválido.' }, { status: 400 })

  try {
    const [profile] = await db.select({ id: voiceProfiles.id }).from(voiceProfiles).where(and(eq(voiceProfiles.id, profileId), eq(voiceProfiles.userId, user.id))).limit(1)
    if (!profile) return NextResponse.json({ error: 'Perfil no encontrado.' }, { status: 404 })
    await db.update(voiceProfiles).set({ isConsented: false, status: 'revoked', updatedAt: new Date() }).where(and(eq(voiceProfiles.id, profileId), eq(voiceProfiles.userId, user.id)))
    await db.insert(voiceConsents).values({ userId: user.id, voiceProfileId: profileId, consentType: 'consent_revoked', consentText: 'La persona usuaria revocó el consentimiento y solicitó desactivar el perfil y retirar el audio generado asociado.', consentVersion: CONSENT_VERSION })
    const generations = await db.select({ taskId: voiceGenerations.taskId, audioObjectKey: voiceGenerations.audioObjectKey }).from(voiceGenerations).where(and(eq(voiceGenerations.voiceProfileId, profileId), eq(voiceGenerations.userId, user.id), eq(voiceGenerations.audioBucket, 'song-audio')))
    const keys = generations.map((item) => item.audioObjectKey).filter((key): key is string => typeof key === 'string' && key.startsWith(`${user.id}/voice/`))
    for (const key of keys) await deletePrivateAudio(user.id, key)
    await db.update(voiceGenerations).set({ status: 'cancelled', progress: 0, audioBucket: null, audioObjectKey: null, audioMimeType: null, byteSize: null, contentHash: null }).where(and(eq(voiceGenerations.voiceProfileId, profileId), eq(voiceGenerations.userId, user.id)))
    return NextResponse.json({ revoked: true }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[voice-profiles] revoke failed', error)
    return NextResponse.json({ error: 'El consentimiento quedó revocado de forma incompleta o no se pudo retirar el audio. Intenta revocar de nuevo para completar el borrado.' }, { status: 503 })
  }
}
