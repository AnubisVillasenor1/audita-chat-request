import { NextResponse } from 'next/server'
import { and, eq, sql } from 'drizzle-orm'

import { getRequestUser } from '@/lib/auth-session'
import { isAdminUser } from '@/lib/admin-access'
import { db } from '@/lib/db'
import { entitlements, songs } from '@/lib/db/schema'

export const runtime = 'nodejs'
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const

export async function GET(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para ver tu plan.', code: 'unauthorized' }, { status: 401, headers: PRIVATE_HEADERS })

  try {
    const adminAccount = isAdminUser(user)
    const [row] = await db.select().from(entitlements).where(eq(entitlements.userId, user.id)).limit(1)
    const [songTotals] = await db.select({
      total: sql<number>`count(*)::int`,
      ready: sql<number>`count(*) filter (where ${songs.status} = 'ready')::int`,
    }).from(songs).where(eq(songs.userId, user.id))
    const lessonTotals = await db.execute<{ count: number }>(sql`
      select count(*)::int as count from lesson_progress
      where user_id = ${user.id} and is_completed = true
    `)
    const lessonsDone = Number(lessonTotals.rows[0]?.count ?? 0)

    const entitlement = row
      ? {
          plan: row.plan,
          active: row.active,
          daily_limit: adminAccount ? 999999 : row.dailyLimit,
          used_today: adminAccount ? 0 : row.usedToday,
          local_daily_limit: adminAccount ? 999999 : row.localDailyLimit,
          local_used_today: adminAccount ? 0 : row.localUsedToday,
          role: adminAccount ? 'admin' : 'user',
          songs_total: songTotals?.total ?? 0,
          songs_ready: songTotals?.ready ?? 0,
          lessons_done: lessonsDone,
          entitlement_reconciliation_required: row.entitlementReconciliationRequired,
          is_admin: adminAccount,
        }
      : {
          plan: adminAccount ? 'pro' : 'free',
          active: adminAccount,
          daily_limit: adminAccount ? 999999 : 0,
          used_today: 0,
          local_daily_limit: adminAccount ? 999999 : 10,
          local_used_today: 0,
          role: adminAccount ? 'admin' : 'user',
          songs_total: songTotals?.total ?? 0,
          songs_ready: songTotals?.ready ?? 0,
          lessons_done: lessonsDone,
          entitlement_reconciliation_required: false,
          is_admin: adminAccount,
        }

    return NextResponse.json({ entitlement, userId: user.id, email: user.email ?? null }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    console.error('[entitlement] lectura Neon falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos leer tu plan.', code: 'read_failed' }, { status: 500, headers: PRIVATE_HEADERS })
  }
}
