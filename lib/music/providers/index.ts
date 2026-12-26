import type { MusicProvider, MusicProviderId } from '@/lib/music/types'
import { resolveActiveProvider } from '@/lib/music/capabilities'
import { FalProvider } from '@/lib/music/providers/fal'
import { HuggingFaceProvider } from '@/lib/music/providers/huggingface'
import { LocalMusicProvider } from '@/lib/music/providers/local'
import { ProviderNotConfiguredError } from '@/lib/music/providers/errors'
import { ReplicateProvider } from '@/lib/music/providers/replicate'
import { SunoProvider } from '@/lib/music/providers/suno'
import { SonicProvider } from '@/lib/music/providers/sonic'

export function getMusicProviderId(): MusicProviderId {
  const active = resolveActiveProvider(process.env)
  if (!active.supported) throw new ProviderNotConfiguredError('Proveedor de música no disponible: ' + active.requested + ' (' + active.reason + ').')
  return active.id
}
export function getMusicProvider(): MusicProvider {
  switch (getMusicProviderId()) {
    case 'huggingface': return new HuggingFaceProvider()
    case 'replicate': return new ReplicateProvider()
    case 'fal': return new FalProvider()
    case 'local': return new LocalMusicProvider()
    case 'suno': return new SunoProvider()
    case 'sonic': return new SonicProvider()
    default: throw new ProviderNotConfiguredError('Proveedor de música no soportado.')
  }
}
