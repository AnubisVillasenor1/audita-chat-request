import { NextResponse } from 'next/server'

import { getRequestUser } from '@/lib/auth-session'
import { pool } from '@/lib/db'
import { COURSE_LESSONS } from '@/lib/course'
import { readBoundedJson } from '@/lib/http/read-body'
import { enforcePolicy } from '@/lib/rate-limit'

export const runtime = 'nodejs'
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const

function validLessonId(value: unknown): value is string {
  return typeof value === 'string' && COURSE_LESSONS.some((lesson) => lesson.id === value.trim())
}

export async function POST(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para guardar tu avance.', code: 'unauthorized' }, { status: 401, headers: PRIVATE_HEADERS })

  const limited = await enforcePolicy(request, 'progress.write', 'Demasiadas actualizaciones de progreso. Espera un momento.', PRIVATE_HEADERS, user.id)
  if (limited) return limited

  const parsed = await readBoundedJson<{ lessonId?: unknown } | null>(request, 4 * 1024)
  if (!parsed.ok) return NextResponse.json({ error: parsed.message, code: parsed.code }, { status: parsed.status, headers: PRIVATE_HEADERS })
  if (!parsed.value || !validLessonId(parsed.value.lessonId)) {
    return NextResponse.json({ error: 'Esa lección no existe en el programa.', code: 'unknown_lesson' }, { status: 400, headers: PRIVATE_HEADERS })
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `INSERT INTO lesson_progress (user_id, lesson_id, is_completed)
       VALUES ($1, $2, true) ON CONFLICT (user_id, lesson_id) DO NOTHING`,
      [user.id, parsed.value.lessonId.trim()],
    )
    const { rows } = await client.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM lesson_progress WHERE user_id = $1 AND is_completed = true',
      [user.id],
    )
    const lessonsDone = Number(rows[0]?.count ?? 0)
    const total = COURSE_LESSONS.length
    const milestones = [
      ['primer_prompt', lessonsDone >= 1],
      ['oido_critico', lessonsDone >= 5],
      ['productor_ia', lessonsDone >= total],
    ] as const
    const awarded: string[] = []
    for (const [code, reached] of milestones) {
      if (!reached) continue
      const inserted = await client.query(
        'INSERT INTO badges (user_id, code) VALUES ($1, $2) ON CONFLICT (user_id, code) DO NOTHING RETURNING code',
        [user.id, code],
      )
      if (inserted.rowCount) awarded.push(code)
    }
    await client.query('COMMIT')
    return NextResponse.json({
      lessons_done: lessonsDone,
      lessons_total: total,
      percent: Math.round((100 * lessonsDone) / total),
      badges: awarded,
    }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    await client.query('ROLLBACK')
    console.error('[progress] guardado en Neon falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos registrar tu progreso.', code: 'write_failed' }, { status: 500, headers: PRIVATE_HEADERS })
  } finally {
    client.release()
  }
}

export async function PATCH(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para guardar tu práctica.', code: 'unauthorized' }, { status: 401, headers: PRIVATE_HEADERS })

  const limited = await enforcePolicy(request, 'progress.write', 'Demasiadas actualizaciones de progreso. Espera un momento.', PRIVATE_HEADERS, user.id)
  if (limited) return limited

  const parsed = await readBoundedJson<{ lessonId?: unknown; checkpoint?: unknown } | null>(request, 20 * 1024)
  if (!parsed.ok) return NextResponse.json({ error: parsed.message, code: parsed.code }, { status: parsed.status, headers: PRIVATE_HEADERS })
  if (!parsed.value || !validLessonId(parsed.value.lessonId)) {
    return NextResponse.json({ error: 'Esa lección no existe en el programa.', code: 'unknown_lesson' }, { status: 400, headers: PRIVATE_HEADERS })
  }
  const checkpoint = parsed.value.checkpoint && typeof parsed.value.checkpoint === 'object' && !Array.isArray(parsed.value.checkpoint)
    ? parsed.value.checkpoint
    : {}

  try {
    await pool.query(
      `INSERT INTO lesson_progress (user_id, lesson_id, checkpoint, is_completed)
       VALUES ($1, $2, $3::jsonb, false)
       ON CONFLICT (user_id, lesson_id) DO UPDATE SET checkpoint = EXCLUDED.checkpoint`,
      [user.id, parsed.value.lessonId.trim(), JSON.stringify(checkpoint)],
    )
    return NextResponse.json({ lessonId: parsed.value.lessonId.trim(), checkpoint }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    console.error('[progress] checkpoint Neon falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos guardar tu práctica.', code: 'write_failed' }, { status: 500, headers: PRIVATE_HEADERS })
  }
}

export async function GET(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para ver tu ruta.', code: 'unauthorized' }, { status: 401, headers: PRIVATE_HEADERS })

  try {
    const [progress, badges] = await Promise.all([
      pool.query<{ lesson_id: string; completed_at: Date; checkpoint: Record<string, unknown>; is_completed: boolean }>(
        'SELECT lesson_id, completed_at, checkpoint, is_completed FROM lesson_progress WHERE user_id = $1 ORDER BY completed_at',
        [user.id],
      ),
      pool.query<{ code: string; earned_at: Date }>(
        'SELECT code, earned_at FROM badges WHERE user_id = $1 ORDER BY earned_at',
        [user.id],
      ),
    ])
    return NextResponse.json({
      completed: progress.rows.filter((row) => row.is_completed).map((row) => ({ lessonId: row.lesson_id, at: row.completed_at })),
      checkpoints: progress.rows.map((row) => ({ lessonId: row.lesson_id, checkpoint: row.checkpoint ?? {} })),
      badges: badges.rows.map((row) => ({ code: row.code, earnedAt: row.earned_at })),
      total: COURSE_LESSONS.length,
    }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    console.error('[progress] lectura Neon falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos cargar tu progreso.', code: 'read_failed' }, { status: 500, headers: PRIVATE_HEADERS })
  }
}
