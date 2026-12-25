import { NextResponse, type NextRequest } from 'next/server'

// Protected routes validate Better Auth sessions in their server handlers.
export function proxy(_request: NextRequest) {
  return NextResponse.next()
}
