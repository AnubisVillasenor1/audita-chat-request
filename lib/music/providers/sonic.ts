import type { GenerateMusicRequest, MusicProvider, ProviderGenerateResult } from '@/lib/music/types'
import { ProviderNotConfiguredError } from '@/lib/music/providers/errors'

function endpoint(): { url: URL; token: string } {
  const raw = process.env.TAMV_SONIC_ENGINE_URL?.trim()
  const token = process.env.TAMV_SONIC_ENGINE_TOKEN?.trim()
  if (!raw || !token) throw new ProviderNotConfiguredError('TAMV Sonic Engine requiere URL y token internos.')
  let url: URL
  try { url = new URL(raw) } catch { throw new ProviderNotConfiguredError('TAMV_SONIC_ENGINE_URL no es una URL válida.') }
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new ProviderNotConfiguredError('TAMV Sonic Engine debe usar HTTPS fuera de localhost.')
  url.pathname = url.pathname.replace(/\/$/, '') + '/v1/generate'
  return { url, token }
}
export class SonicProvider implements MusicProvider {
  readonly id = 'sonic' as const
  async generate(request: GenerateMusicRequest): Promise<ProviderGenerateResult> {
    const { url, token } = endpoint()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          prompt: request.prompt, lyrics: request.lyrics,
          instrumental: request.instrumental ?? !request.lyrics,
          duration_seconds: Math.max(5, Math.min(120, Math.round(request.duration ?? 30))),
          title: request.title, genre: request.genre, callback_url: request.callbackUrl,
        }),
        cache: 'no-store', signal: controller.signal,
      })
      const payload = await response.json().catch(() => null) as Record<string, unknown> | null
      if (!response.ok) throw new Error('TAMV Sonic Engine rechazó la solicitud (' + response.status + ').')
      if (!payload || typeof payload.taskId !== 'string' || !payload.taskId || payload.status !== 'queued') throw new Error('Respuesta inválida de TAMV Sonic Engine; se requiere taskId y status=queued.')
      return { taskId: payload.taskId, provider: this.id, model: typeof payload.model === 'string' ? payload.model : undefined, status: 'processing' }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw new Error('TAMV Sonic Engine excedió el tiempo de respuesta.')
      throw error
    } finally { clearTimeout(timer) }
  }
}
