import { and, desc, eq, sql } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { songs } from '@/lib/db/schema'
import { deletePrivateAudio, signPrivateAudio } from '@/lib/storage'

export const runtime = 'nodejs'

const SIGNED_URL_TTL_SECONDS = 3600
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const
const PAGE_SIZE_MAX = 50

function positiveInt(value: string | null, fallback: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 1) return fallback
  return Math.min(max, Math.round(parsed))
}

export async function GET(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para ver tu biblioteca.', code: 'unauthorized' }, { status: 401 })

  const url = new URL(request.url)
  const take = positiveInt(url.searchParams.get('limit'), 20, PAGE_SIZE_MAX)
  const page = positiveInt(url.searchParams.get('page'), 1, 1000)
  const offset = (page - 1) * take

  try {
    const [rows, totals] = await Promise.all([
      db.select({
        id: songs.id,
        title: songs.title,
        prompt: songs.prompt,
        genre: songs.genre,
        tempo: songs.tempo,
        engine: songs.engine,
        status: songs.status,
        audio_url: songs.audioUrl,
        storage_path: songs.storagePath,
        duration_seconds: songs.durationSeconds,
        error: songs.error,
        lesson_id: songs.lessonId,
        created_at: songs.createdAt,
      }).from(songs).where(eq(songs.userId, user.id)).orderBy(desc(songs.createdAt)).limit(take).offset(offset),
      db.select({ count: sql<number>`count(*)::int` }).from(songs).where(eq(songs.userId, user.id)),
    ])

    const playable = await Promise.all(rows.map(async (song) => {
      let signed: string | null = null
      if (song.storage_path) {
        try {
          signed = await signPrivateAudio(user.id, song.storage_path, SIGNED_URL_TTL_SECONDS)
        } catch (error) {
          console.error('[songs] no se pudo firmar el audio privado', error instanceof Error ? error.message : String(error))
        }
      }
      return { ...song, playableUrl: signed ?? song.audio_url ?? null }
    }))

    const total = totals[0]?.count ?? 0
    return NextResponse.json({
      songs: playable,
      page,
      perPage: take,
      total,
      totalPages: Math.max(1, Math.ceil(total / take)),
      signedUrlsExpireIn: SIGNED_URL_TTL_SECONDS,
    }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    console.error('[songs] listado falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos cargar tu biblioteca.', code: 'read_failed' }, { status: 500, headers: PRIVATE_HEADERS })
  }
}

export async function DELETE(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para borrar.', code: 'unauthorized' }, { status: 401 })

  const url = new URL(request.url)
  const body = (await request.json().catch(() => null)) as { songId?: unknown } | null
  const songId = String(body?.songId ?? url.searchParams.get('songId') ?? '')
  if (!/^[0-9a-f-]{36}$/i.test(songId)) {
    return NextResponse.json({ error: 'Identificador de canción inválido.', code: 'invalid_request' }, { status: 400 })
  }

  try {
    const [song] = await db.select({ id: songs.id, storagePath: songs.storagePath })
      .from(songs).where(and(eq(songs.id, songId), eq(songs.userId, user.id))).limit(1)
    if (!song) return NextResponse.json({ error: 'Esa canción no está en tu biblioteca.', code: 'not_found' }, { status: 404 })

    if (song.storagePath) {
      try {
        await deletePrivateAudio(user.id, song.storagePath)
      } catch (error) {
        console.error('[songs] audio huérfano tras el borrado', error instanceof Error ? error.message : String(error))
      }
    }

    await db.delete(songs).where(and(eq(songs.id, songId), eq(songs.userId, user.id)))
    return NextResponse.json({ deleted: songId }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    console.error('[songs] borrado falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos borrar la canción.', code: 'delete_failed' }, { status: 500, headers: PRIVATE_HEADERS })
  }
}
