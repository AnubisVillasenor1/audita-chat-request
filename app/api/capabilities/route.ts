import { NextResponse } from 'next/server'

import { getCapabilityInventory } from '@/lib/music/capabilities'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Inventario de capacidades musicales, sin secretos.
 *
 * Publica únicamente nombres de variables faltantes y estados booleanos; la
 * interfaz lo consume para mostrar sólo controles respaldados por una función
 * real. El detalle operativo completo sigue en `/api/health`.
 */
export async function GET() {
  const inventory = getCapabilityInventory()
  const response = NextResponse.json(
    {
      activeProvider: inventory.activeProvider,
      activeProviderRequested: inventory.activeProviderRequested,
      activeProviderSupported: inventory.activeProviderSupported,
      providers: inventory.providers.map((provider) => ({
        id: provider.id,
        label: provider.label,
        mode: provider.mode,
        active: provider.active,
        configured: provider.configured,
        ready: provider.ready,
        missing: provider.missing,
        blockers: provider.blockers,
        operations: provider.operations,
        durationSeconds: provider.durationSeconds,
        outputFormats: provider.outputFormats,
        rights: provider.rights,
        limitations: provider.limitations,
      })),
      engines: inventory.engines,
      generatedAt: inventory.generatedAt,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
  response.headers.set('X-Robots-Tag', 'noindex')
  return response
}
