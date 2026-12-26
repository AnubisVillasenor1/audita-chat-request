import { NextResponse } from 'next/server'

import { getArtifactForUser } from '@/lib/audio/artifacts'
import { getRequestUser } from '@/lib/auth-session'
import { signPrivateAudio } from '@/lib/storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** Enlace temporal autenticado para escuchar o descargar una versión concreta. */
export async function GET(request: Request, { params }: { params: Promise<{ artifactId: string }> }) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para descargar esta versión.', code: 'unauthorized' }, { status: 401 })
  const { artifactId } = await params
  if (!UUID_RE.test(artifactId)) return NextResponse.json({ error: 'Identificador de artefacto inválido.', code: 'invalid_request' }, { status: 400 })

  try {
    const artifact = await getArtifactForUser(user.id, artifactId)
    if (!artifact) return NextResponse.json({ error: 'Versión no encontrada.', code: 'not_found' }, { status: 404 })
    const url = await signPrivateAudio(user.id, artifact.storagePath, 3600)
    return new NextResponse(null, {
      status: 302,
      headers: { Location: url, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
    })
  } catch (error) {
    console.error('[artifacts] firma falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json({ error: 'El almacenamiento no está disponible.', code: 'storage_unavailable' }, { status: 503 })
  }
}
