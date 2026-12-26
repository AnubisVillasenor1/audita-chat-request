import { headers } from 'next/headers'

import { auth } from '@/lib/auth'

/**
 * Resuelve la sesión sin convertir una caída de la base de datos en un 500:
 * sin sesión verificable la petición sigue tratándose como anónima y cada ruta
 * decide si exige 401. El fallo se registra para diagnóstico operativo.
 */
async function resolveUser(requestHeaders: Headers) {
  try {
    const session = await auth.api.getSession({ headers: requestHeaders })
    return session?.user ?? null
  } catch (error) {
    console.error('[auth] no se pudo resolver la sesión', error instanceof Error ? error.message : String(error))
    return null
  }
}

export async function getCurrentUser() {
  return resolveUser(await headers())
}

export async function getRequestUser(request: Request) {
  return resolveUser(request.headers)
}
