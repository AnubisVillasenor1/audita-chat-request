import { lookup } from 'node:dns/promises'
import net from 'node:net'

import { detectAudioContainer } from '@/lib/audio-file-signature.mjs'
import { hashAudioBytes } from '@/lib/audio/artifacts'
import { isProductionEnv } from '@/lib/music/capabilities'
import { signPrivateAudio, storePrivateAudio } from '@/lib/storage'

/**
 * Descarga el audio terminado de un proveedor y lo archiva en el bucket
 * privado del usuario.
 *
 * Los proveedores devuelven URLs temporales que caducan; sin este paso la
 * biblioteca dependía de que el enlace siguiera vivo. La URL viene dentro de un
 * callback ya verificado, pero aun así se valida destino (sin hosts privados,
 * sin redirecciones hacia la red interna) y tamaño máximo antes de guardar.
 */

const MAX_AUDIO_BYTES = 25 * 1024 * 1024
const MAX_REDIRECTS = 2
const FETCH_TIMEOUT_MS = 20_000

const MIME_BY_CONTAINER = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
} as const

export type AudioContainer = keyof typeof MIME_BY_CONTAINER

export type IngestResult =
  | {
      ok: true
      storagePath: string
      mimeType: string
      format: AudioContainer
      byteSize: number
      contentHash: string
      signedUrl: string
    }
  | { ok: false; reason: string }

function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number)
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    )
  }
  if (net.isIPv6(address)) {
    const lower = address.toLowerCase()
    if (lower === '::1' || lower === '::') return true
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPrivateAddress(mapped[1])
    return false
  }
  return true
}

async function assertPublicAudioUrl(raw: string, production: boolean): Promise<URL> {
  const url = new URL(raw)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && !production)) {
    throw new Error('protocolo no permitido')
  }
  if (url.username || url.password) throw new Error('credenciales en URL no permitidas')
  if (url.port && url.port !== '443' && url.port !== '80') throw new Error('puerto no permitido')
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('host interno no permitido')
  }
  if (net.isIP(hostname)) {
    if (isPrivateAddress(hostname)) throw new Error('IP privada no permitida')
    return url
  }
  const addresses = await lookup(hostname, { all: true, verbatim: true })
  if (!addresses.length) throw new Error('el host no resuelve')
  if (addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error('el host resuelve a una red privada')
  }
  return url
}

async function fetchPublicAudio(raw: string, production: boolean): Promise<Response> {
  let current = raw
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const url = await assertPublicAudioUrl(current, production)
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'audio/*,*/*;q=0.5' },
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location || hop === MAX_REDIRECTS) throw new Error('demasiadas redirecciones')
      current = new URL(location, url).toString()
      continue
    }
    return response
  }
  throw new Error('redirección inválida')
}

export async function ingestRemoteAudio(input: {
  userId: string
  songId: string
  url: string
  production?: boolean
}): Promise<IngestResult> {
  try {
    const production = input.production ?? isProductionEnv()
    const response = await fetchPublicAudio(input.url, production)
    if (!response.ok) return { ok: false, reason: `el origen respondió ${response.status}` }
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES) {
      return { ok: false, reason: 'el audio supera el límite de 25 MB' }
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!bytes.byteLength) return { ok: false, reason: 'el audio llegó vacío' }
    if (bytes.byteLength > MAX_AUDIO_BYTES) return { ok: false, reason: 'el audio supera el límite de 25 MB' }
    const container = detectAudioContainer(bytes)
    if (!container) return { ok: false, reason: 'contenido sin contenedor de audio reconocido' }

    const mimeType = MIME_BY_CONTAINER[container]
    const storagePath = `${input.userId}/${input.songId}.${container}`
    await storePrivateAudio(input.userId, storagePath, bytes, mimeType)
    const signedUrl = await signPrivateAudio(input.userId, storagePath, 3600)
    return {
      ok: true,
      storagePath,
      mimeType,
      format: container,
      byteSize: bytes.byteLength,
      contentHash: hashAudioBytes(bytes),
      signedUrl,
    }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'error al descargar el audio' }
  }
}
