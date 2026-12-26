import { NextResponse } from 'next/server'

import { getMusicCapabilities } from '@/lib/music/capabilities'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Read-only readiness endpoint for the 25-feature music matrix.
 * Never returns credential values or claims that external services were tested.
 */
export async function GET() {
  const result = getMusicCapabilities()
  return NextResponse.json(result, {
    headers: {
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
