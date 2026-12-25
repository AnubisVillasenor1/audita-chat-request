import { and, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { voiceGenerations, voiceProfiles } from '@/lib/db/schema'
import { signPrivateAudio } from '@/lib/storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ taskId: string }> }

export async function GET(request: Request, { params }: Props) {
  const { taskId } = await params
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(taskId)) return NextResponse.json({ error: 'Identificador de generación inválido.' }, { status: 400 })
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para escuchar esta voz.' }, { status: 401 })
  try {
    const [generation] = await db.select({ profileId: voiceGenerations.voiceProfileId, status: voiceGenerations.status, audioBucket: voiceGenerations.audioBucket, audioObjectKey: voiceGenerations.audioObjectKey, audioMimeType: voiceGenerations.audioMimeType }).from(voiceGenerations).where(and(eq(voiceGenerations.taskId, taskId), eq(voiceGenerations.userId, user.id))).limit(1)
    if (!generation) return NextResponse.json({ error: 'Generación no encontrada.' }, { status: 404 })
    if (generation.status !== 'completed' || generation.audioBucket !== 'song-audio' || typeof generation.audioObjectKey !== 'string' || !generation.audioObjectKey.startsWith(`${user.id}/voice/`)) return NextResponse.json({ error: 'El audio no está disponible.' }, { status: 404 })
    const [profile] = await db.select({ isConsented: voiceProfiles.isConsented, status: voiceProfiles.status }).from(voiceProfiles).where(and(eq(voiceProfiles.id, generation.profileId), eq(voiceProfiles.userId, user.id))).limit(1)
    if (!profile?.isConsented || profile.status !== 'active') return NextResponse.json({ error: 'El consentimiento de este perfil fue revocado.' }, { status: 404 })
    const signedUrl = await signPrivateAudio(user.id, generation.audioObjectKey, 300)
    return NextResponse.redirect(signedUrl, { status: 302, headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } })
  } catch (error) {
    console.error('[voice-generation] audio signing failed', error)
    return NextResponse.json({ error: 'El almacenamiento de audio no está disponible.' }, { status: 503 })
  }
}
