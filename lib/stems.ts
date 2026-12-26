import { getStemServiceConfig, isProductionEnv } from '@/lib/music/capabilities'

/**
 * Cliente del servicio privado de separación en stems (Demucs, MIT).
 *
 * La app nunca ejecuta el modelo: envía el WAV por la red privada con el token
 * interno y valida la respuesta antes de que el llamador guarde nada. Si el
 * servicio no está configurado, la operación falla cerrado con el motivo.
 */

export const STEM_SEPARATION_MAX_BYTES = 25 * 1024 * 1024
export const STEM_MAX_STEM_BYTES = 40 * 1024 * 1024
export const STEM_SERVICE_TIMEOUT_MS = 240_000

export interface StemPayload {
  name: string
  label: string
  format: 'wav'
  mimeType: 'audio/wav'
  sampleRate: number
  channels: number
  durationSeconds: number
  byteSize: number
  contentHash: string
  rmsDb: number
  peakDb: number
  audioBase64: string
}

export interface StemSeparationResult {
  provider: string
  engine: string
  engineVersion: string
  model: string
  license: string
  licenseUrl: string | null
  durationSeconds: number
  sampleRate: number
  stems: StemPayload[]
}

export type StemSeparationOutcome =
  | { ok: true; result: StemSeparationResult }
  | { ok: false; status: number; code: string; error: string; missing?: string[] }

const STEM_NAME_RE = /^[a-z][a-z0-9_-]{1,19}$/
const HASH_RE = /^[a-f0-9]{64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1'
}

export function parseStemServiceResponse(payload: unknown): StemSeparationResult | null {
  if (!isRecord(payload)) return null
  if (typeof payload.provider !== 'string' || payload.provider !== 'demucs') return null
  if (typeof payload.model !== 'string' || !payload.model.trim()) return null
  if (!Array.isArray(payload.stems) || payload.stems.length < 2 || payload.stems.length > 8) return null
  const duration = finite(payload.durationSeconds)
  const sampleRate = finite(payload.sampleRate)
  if (duration === null || duration <= 0 || duration > 3600) return null
  if (sampleRate === null || sampleRate < 8000 || sampleRate > 192000) return null

  const stems: StemPayload[] = []
  for (const raw of payload.stems) {
    if (!isRecord(raw)) return null
    const name = typeof raw.name === 'string' ? raw.name : ''
    const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 60) : ''
    const format = raw.format === 'wav' ? 'wav' : null
    const mimeType = raw.mimeType === 'audio/wav' ? 'audio/wav' : null
    const stemRate = finite(raw.sampleRate)
    const channels = finite(raw.channels)
    const stemDuration = finite(raw.durationSeconds)
    const byteSize = finite(raw.byteSize)
    const contentHash = typeof raw.contentHash === 'string' ? raw.contentHash : ''
    const rmsDb = finite(raw.rmsDb)
    const peakDb = finite(raw.peakDb)
    const audioBase64 = typeof raw.audioBase64 === 'string' ? raw.audioBase64 : ''
    if (!STEM_NAME_RE.test(name) || !label || !format || !mimeType) return null
    if (stemRate === null || stemRate < 8000 || stemRate > 192000) return null
    if (channels === null || channels < 1 || channels > 8) return null
    if (stemDuration === null || stemDuration <= 0 || stemDuration > 3600) return null
    if (byteSize === null || byteSize < 44 || byteSize > STEM_MAX_STEM_BYTES) return null
    if (!HASH_RE.test(contentHash) || rmsDb === null || peakDb === null) return null
    if (audioBase64.length < 60 || audioBase64.length > Math.ceil((STEM_MAX_STEM_BYTES * 4) / 3) + 8) return null
    stems.push({
      name,
      label,
      format,
      mimeType,
      sampleRate: Math.round(stemRate),
      channels: Math.round(channels),
      durationSeconds: stemDuration,
      byteSize,
      contentHash,
      rmsDb,
      peakDb,
      audioBase64,
    })
  }
  if (new Set(stems.map((stem) => stem.name)).size !== stems.length) return null

  return {
    provider: payload.provider,
    engine: typeof payload.engine === 'string' ? payload.engine : 'demucs',
    engineVersion: typeof payload.engineVersion === 'string' ? payload.engineVersion : 'unknown',
    model: payload.model,
    license: typeof payload.license === 'string' ? payload.license : 'MIT',
    licenseUrl: typeof payload.licenseUrl === 'string' ? payload.licenseUrl : null,
    durationSeconds: duration,
    sampleRate: Math.round(sampleRate),
    stems,
  }
}

export async function requestStemSeparation(input: {
  audio: Uint8Array
  taskId?: string
  filename?: string
}): Promise<StemSeparationOutcome> {
  const config = getStemServiceConfig()
  if (!config.configured || !config.url || !config.token) {
    return {
      ok: false,
      status: 503,
      code: 'stem_service_not_configured',
      error: `La separación en stems no está configurada. Falta ${config.missing.join(', ')}.`,
      missing: config.missing,
    }
  }
  if (input.audio.byteLength === 0) {
    return { ok: false, status: 400, code: 'empty_audio', error: 'El audio está vacío.' }
  }
  if (input.audio.byteLength > STEM_SEPARATION_MAX_BYTES) {
    return { ok: false, status: 413, code: 'audio_too_large', error: 'El audio supera el límite de 25 MB para separar.' }
  }

  let endpoint: URL
  try {
    const base = new URL(config.url.endsWith('/') ? config.url : `${config.url}/`)
    if (!['http:', 'https:'].includes(base.protocol)) throw new Error('protocol')
    if (isProductionEnv() && (base.protocol !== 'https:' || isLoopbackHost(base.hostname))) {
      return {
        ok: false,
        status: 503,
        code: 'stem_service_insecure',
        error: 'STEM_SEPARATION_URL debe ser HTTPS público en producción.',
      }
    }
    endpoint = new URL('v1/separate', base)
  } catch {
    return { ok: false, status: 503, code: 'stem_service_misconfigured', error: 'STEM_SEPARATION_URL no es una URL http(s) válida.' }
  }

  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${config.token}`,
      },
      body: JSON.stringify({
        taskId: input.taskId ?? null,
        filename: input.filename ?? null,
        audioBase64: Buffer.from(input.audio).toString('base64'),
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(STEM_SERVICE_TIMEOUT_MS),
    })
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    return {
      ok: false,
      status: timedOut ? 504 : 502,
      code: timedOut ? 'stem_service_timeout' : 'stem_service_unreachable',
      error: timedOut
        ? 'El servicio de separación agotó el tiempo de espera. Prueba con un audio más corto.'
        : 'No se pudo contactar con el servicio de separación.',
    }
  }

  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!response.ok) {
    const detail = typeof payload?.detail === 'string' ? payload.detail.slice(0, 400) : null
    if (response.status === 401 || response.status === 403) {
      return { ok: false, status: 502, code: 'stem_service_auth_error', error: 'El servicio de separación rechazó la credencial interna.' }
    }
    if (response.status === 413) {
      return { ok: false, status: 413, code: 'audio_too_large', error: detail ?? 'El audio supera el límite del servicio de separación.' }
    }
    if (response.status === 415 || response.status === 422 || response.status === 400) {
      return { ok: false, status: response.status, code: 'stems_rejected', error: detail ?? 'El servicio de separación rechazó el audio.' }
    }
    return { ok: false, status: 502, code: 'stem_service_error', error: 'El servicio de separación falló.' }
  }

  const result = parseStemServiceResponse(payload)
  if (!result) {
    return { ok: false, status: 502, code: 'stem_service_invalid_response', error: 'El servicio de separación devolvió un contrato inválido.' }
  }
  return { ok: true, result }
}
