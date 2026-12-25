import { NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'

import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { entitlements, profiles } from '@/lib/db/schema'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session?.user) {
    return NextResponse.json({ error: 'Inicia sesión para configurar tu cuenta.' }, { status: 401 })
  }

  const user = session.user
  const [profile] = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, user.id)).limit(1)
  if (!profile) {
    await db.insert(profiles).values({
      id: user.id,
      displayName: user.name.slice(0, 120),
      role: user.role === 'admin' ? 'admin' : 'user',
    }).onConflictDoNothing()
  }

  await db.insert(entitlements).values({ userId: user.id }).onConflictDoNothing()
  return NextResponse.json({ ready: true }, { headers: { 'Cache-Control': 'private, no-store' } })
}
