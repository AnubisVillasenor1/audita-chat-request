import { NextResponse } from 'next/server'

import { getEditableSong } from '@/lib/audio/artifacts'
import { getRequestUser } from '@/lib/auth-session'
import { getRightsForSong } from '@/lib/rights'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function GET(request: Request, { params }: { params: Promise<{ songId: string }> }) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para ver la procedencia.', code: 'unauthorized' }, { status: 401 })
  const { songId } = await params
  if (!UUID_RE.test(songId)) return NextResponse.json({ error: 'Identificador de canción inválido.', code: 'invalid_request' }, { status: 400 })

  try {
    const song = await getEditableSong(user.id, songId)
    if (!song) return NextResponse.json({ error: 'Esa canción no está en tu biblioteca.', code: 'not_found' }, { status: 404 })
    const records = await getRightsForSong(user.id, songId)
    return NextResponse.json(
      {
        songId,
        rights: records.map((record) => ({
          id: record.id,
          provider: record.provider,
          model: record.model,
          source: record.source,
          licenseName: record.licenseName,
          licenseUrl: record.licenseUrl,
          commercialUse: record.commercialUse,
          consentRequired: record.consentRequired,
          consentStatus: record.consentStatus,
          consentNote: record.consentNote,
          notes: record.notes,
          termsSnapshot: record.termsSnapshot,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        })),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    console.error('[rights] lectura falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'No pudimos cargar la procedencia.', code: 'read_failed' }, { status: 500 })
  }
}
