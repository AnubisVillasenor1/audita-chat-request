import { eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { db } from '@/lib/db'
import { certificates, examAttempts } from '@/lib/db/schema'

export const runtime = 'nodejs'

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const

/**
 * Verificación pública de constancias: introduce el código y devuelve
 * emisor, fecha y estado. La lectura se limita a las columnas publicables
 * (código, fecha y puntaje); nunca expone user_id ni el detalle de respuestas.
 */
export async function GET(request: Request) {
  const code = (new URL(request.url).searchParams.get('code') ?? '').trim().toUpperCase()
  if (!code) {
    return NextResponse.json({ error: 'Escribe el código de la constancia.', code: 'invalid_request' }, { status: 400, headers: PRIVATE_HEADERS })
  }
  if (code.length > 64) {
    return NextResponse.json({ valid: false, code: 'not_found' }, { status: 404, headers: PRIVATE_HEADERS })
  }

  try {
    const [row] = await db
      .select({
        code: certificates.code,
        issuedAt: certificates.issuedAt,
        score: examAttempts.score,
      })
      .from(certificates)
      .leftJoin(examAttempts, eq(certificates.examAttemptId, examAttempts.id))
      .where(eq(certificates.code, code))
      .limit(1)

    if (!row) {
      return NextResponse.json({ valid: false, code: 'not_found' }, { status: 404, headers: PRIVATE_HEADERS })
    }

    return NextResponse.json({
      valid: true,
      code: row.code,
      issuer: 'TAMV Online Network',
      issuedAt: row.issuedAt,
      score: row.score ?? null,
      note: 'Constancia por participación (no acredita título oficial).',
    }, { headers: PRIVATE_HEADERS })
  } catch (error) {
    console.error('[certificado] verificación falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos verificar.', code: 'read_failed' }, { status: 500, headers: PRIVATE_HEADERS })
  }
}
