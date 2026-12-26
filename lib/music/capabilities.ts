import type { MusicProviderId } from '@/lib/music/types'

export type MusicCapabilityStatus = 'implemented' | 'partial' | 'provider_required' | 'not_implemented'
export interface MusicCapability {
  id: string; name: string; status: MusicCapabilityStatus
  layer: 'browser' | 'server' | 'provider' | 'legal' | 'operations'
  description: string; dependency?: string
}
export interface ProviderRightsProfile {
  licenseName: string
  licenseUrl: string | null
  commercialUse: 'allowed' | 'restricted' | 'unknown'
  consent: 'lyrics-declaration' | 'not-required'
  note: string
}
type ProviderDefinition = {
  operations: { callback: boolean; synchronous: boolean }
  requiredEnv: string[]
  rights: ProviderRightsProfile
}
const unknownRights = (name: string): ProviderRightsProfile => ({
  licenseName: name, licenseUrl: null, commercialUse: 'unknown',
  consent: 'lyrics-declaration', note: 'Confirma los términos aplicables del proveedor/modelo antes de explotación comercial.'
})
export const MUSIC_PROVIDER_CAPABILITIES: Record<MusicProviderId, ProviderDefinition> = {
  suno: { operations: { callback: true, synchronous: false }, requiredEnv: ['API_KEY', 'GENERATOR_CALLBACK_SECRET'], rights: unknownRights('Términos del proveedor Suno') },
  replicate: { operations: { callback: true, synchronous: false }, requiredEnv: ['REPLICATE_API_TOKEN', 'REPLICATE_ACE_STEP_MODEL'], rights: unknownRights('Licencia del modelo Replicate configurado') },
  fal: { operations: { callback: true, synchronous: false }, requiredEnv: ['FAL_KEY', 'FAL_ACE_STEP_MODEL'], rights: unknownRights('Licencia del modelo fal configurado') },
  huggingface: { operations: { callback: false, synchronous: true }, requiredEnv: ['HUGGINGFACEHUB_API_TOKEN'], rights: unknownRights('Licencia del modelo Hugging Face configurado') },
  local: { operations: { callback: false, synchronous: true }, requiredEnv: ['LOCAL_MUSIC_API_URL'], rights: unknownRights('Motor musical local') },
  sonic: { operations: { callback: true, synchronous: false }, requiredEnv: ['TAMV_SONIC_ENGINE_URL', 'TAMV_SONIC_ENGINE_TOKEN'], rights: { licenseName: 'MusicGen: licencia del modelo debe verificarse', licenseUrl: 'https://github.com/facebookresearch/audiocraft/blob/main/model-card.md', commercialUse: 'restricted', consent: 'lyrics-declaration', note: 'El modelo predeterminado MusicGen puede restringir el uso comercial. Verifica la licencia de los pesos antes de explotación comercial.' } },
}
export function resolveActiveProvider(env: Record<string, string | undefined> = process.env):
  { supported: true; id: MusicProviderId; requested: string | null } |
  { supported: false; requested: string; reason: string } {
  const requested = env.MUSIC_PROVIDER?.trim().toLowerCase() || null
  const available = (id: MusicProviderId) => MUSIC_PROVIDER_CAPABILITIES[id].requiredEnv.every((key) => Boolean(env[key]?.trim()))
  if (requested) {
    if (!(requested in MUSIC_PROVIDER_CAPABILITIES)) return { supported: false, requested, reason: 'unsupported_provider' }
    const id = requested as MusicProviderId
    if (!available(id)) return { supported: false, requested, reason: 'provider_not_configured' }
    return { supported: true, id, requested }
  }
  const precedence: MusicProviderId[] = ['sonic', 'suno', 'replicate', 'fal', 'huggingface', 'local']
  const id = precedence.find(available)
  return id ? { supported: true, id, requested: null } : { supported: false, requested: 'none', reason: 'no_provider_configured' }
}
export function getProviderRights(provider: MusicProviderId, env: Record<string, string | undefined> = process.env): ProviderRightsProfile {
  if (provider === 'sonic') {
    const model = env.TAMV_SONIC_MUSICGEN_MODEL?.trim() || 'facebook/musicgen-small'
    const license = env.TAMV_SONIC_MODEL_LICENSE?.trim()
    if (license) return { ...MUSIC_PROVIDER_CAPABILITIES.sonic.rights, licenseName: license, commercialUse: env.TAMV_SONIC_COMMERCIAL_USE === 'allowed' ? 'allowed' : 'unknown', note: 'Licencia declarada por configuración; verifica sus términos y conserva evidencia.' }
    return { ...MUSIC_PROVIDER_CAPABILITIES.sonic.rights, licenseName: 'Modelo ' + model + ' — licencia por verificar' }
  }
  return MUSIC_PROVIDER_CAPABILITIES[provider].rights
}
export function getMusicCapabilities() {
  const provider = resolveActiveProvider(process.env)
  const hasProvider = provider.supported
  const selected = provider.supported ? provider.id : null
  const features: MusicCapability[] = [
    { id: 'complete-song', name: 'Canciones completas', status: hasProvider ? 'partial' : 'provider_required', layer: 'provider', description: 'La ruta asíncrona existe; disponibilidad y calidad dependen del proveedor.' },
    { id: 'text-to-music', name: 'Texto a música', status: hasProvider ? 'partial' : 'provider_required', layer: 'provider', description: 'Generación condicionada por texto; no existe equivalencia universal entre modelos.' },
    { id: 'singing-voice', name: 'Voces cantadas', status: hasProvider ? 'partial' : 'provider_required', layer: 'provider', description: 'Solo modelos compatibles generan canto real.' },
    { id: 'multilingual', name: 'Generación multilingüe', status: hasProvider ? 'partial' : 'provider_required', layer: 'provider', description: 'Los idiomas soportados deben validarse por modelo.' },
    { id: 'lyrics', name: 'Letras', status: 'partial', layer: 'server', description: 'Se admiten letras de usuario; generación automática no es universal.' },
    { id: 'genre-control', name: 'Control de género', status: 'implemented', layer: 'browser', description: 'Catálogo local de perfiles y arreglos deterministas.' },
    { id: 'tempo-rhythm', name: 'Tempo y ritmo', status: 'implemented', layer: 'browser', description: 'El compositor local admite BPM; no garantiza BPM exacto en audio remoto.' },
    { id: 'instrumental', name: 'Instrumentales', status: 'partial', layer: 'browser', description: 'El sintetizador local crea instrumentales; generación avanzada depende de modelo.' },
    { id: 'stems', name: 'Separación de stems', status: 'not_implemented', layer: 'provider', description: 'No hay separación de stems verificada en la API principal.' },
    { id: 'remix', name: 'Remix y variaciones', status: 'partial', layer: 'browser', description: 'Hay variaciones locales; remix semántico requiere modelo compatible.' },
    { id: 'section-edit', name: 'Edición por secciones', status: 'not_implemented', layer: 'provider', description: 'No hay editor no destructivo integrado.' },
    { id: 'extend-audio', name: 'Extensión de audio', status: 'partial', layer: 'provider', description: 'Solo algunos modelos permiten continuación.' },
    { id: 'audio-reference', name: 'Audio de referencia', status: 'not_implemented', layer: 'provider', description: 'No hay flujo integral de carga, autorización y conditioning.' },
    { id: 'exports', name: 'Exportación', status: 'partial', layer: 'server', description: 'Formatos y permanencia dependen del proveedor y storage.' },
    { id: 'multitrack', name: 'Multipista', status: 'partial', layer: 'browser', description: 'Capas locales no equivalen a un DAW completo.' },
    { id: 'mastering', name: 'Masterización', status: 'partial', layer: 'browser', description: 'No se certifican LUFS/true peak ni masterización profesional completa.' },
    { id: 'video-sync', name: 'Sincronización con vídeo', status: 'not_implemented', layer: 'browser', description: 'No existe timeline audiovisual integrado.' },
    { id: 'soundtrack', name: 'Bandas sonoras', status: 'partial', layer: 'browser', description: 'Hay planificación de estructura; no análisis automático de escenas.' },
    { id: 'voice-conversion', name: 'Conversión vocal', status: 'not_implemented', layer: 'provider', description: 'No hay adaptador verificado con consentimiento.' },
    { id: 'midi', name: 'MIDI', status: 'partial', layer: 'browser', description: 'Eventos internos no prueban exportación MIDI estándar.' },
    { id: 'commercial-rights', name: 'Derechos comerciales', status: 'partial', layer: 'legal', description: 'La licencia efectiva debe vincularse a cada artefacto.' },
    { id: 'ip-provenance', name: 'Procedencia', status: 'partial', layer: 'legal', description: 'Falta expediente integral de origen, consentimiento y licencia por artefacto.' },
    { id: 'library-collaboration', name: 'Biblioteca y colaboración', status: 'partial', layer: 'server', description: 'Hay persistencia por usuario; colaboración/versionado no están completos.' },
    { id: 'api-integration', name: 'API e integración', status: 'partial', layer: 'server', description: 'Hay rutas de generación, estado y callbacks; dependen de configuración y pruebas.' },
    { id: 'cost-controls', name: 'Costes y cuotas', status: 'partial', layer: 'operations', description: 'Hay reserva/devolución de cupos; falta conciliación uniforme de costes reales.' },
  ]
  const count = (status: MusicCapabilityStatus) => features.filter((feature) => feature.status === status).length
  return {
    schemaVersion: 1 as const, generatedAt: new Date().toISOString(),
    provider: { configured: hasProvider, selected, reason: provider.supported ? null : provider.reason },
    summary: { total: features.length, implemented: count('implemented'), partial: count('partial'), providerRequired: count('provider_required'), notImplemented: count('not_implemented') },
    features,
  }
}
