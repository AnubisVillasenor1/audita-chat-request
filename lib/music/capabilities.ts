import type { MusicProviderId } from '@/lib/music/types'

const WAV_EDITING_OPERATIONS = ['trim', 'gain', 'normalize', 'fadeIn', 'fadeOut', 'export-wav'] as const
export type SupportLevel = 'yes' | 'no' | 'model-dependent'
export type MusicCapabilityStatus = 'implemented' | 'partial' | 'provider_required' | 'not_implemented'
export interface MusicCapability {
  id: string; name: string; status: MusicCapabilityStatus
  layer: 'browser' | 'server' | 'provider' | 'legal' | 'operations'
  description: string; dependency?: string
}
export interface ProviderRightsProfile {
  licenseName: string; licenseUrl: string | null
  commercialUse: 'allowed' | 'restricted' | 'unknown'
  consent: 'lyrics-declaration' | 'not-required'; note: string
}
type ProviderDefinition = {
  id: MusicProviderId; label: string; mode: 'sync' | 'async'
  config: { required: string[] }
  operations: { callback: boolean; vocals: SupportLevel; instrumental: SupportLevel; textToMusic: SupportLevel }
  durationSeconds: { configurable: boolean; min?: number; max?: number; note?: string }
  outputFormats: string[]; rights: ProviderRightsProfile; limitations: string[]
}
const unknownRights = (name: string): ProviderRightsProfile => ({
  licenseName: name, licenseUrl: null, commercialUse: 'unknown',
  consent: 'lyrics-declaration', note: 'Verifica los términos vigentes del proveedor y modelo antes de autorizar explotación comercial.'
})
const musicGenRights: ProviderRightsProfile = {
  licenseName: 'MusicGen — CC-BY-NC-4.0 (modelo predeterminado; confirmar versión)',
  licenseUrl: 'https://github.com/facebookresearch/audiocraft/blob/main/model-card.md',
  commercialUse: 'restricted', consent: 'lyrics-declaration',
  note: 'Los pesos predeterminados de MusicGen están sujetos a restricciones no comerciales. No declarar uso comercial permitido sin verificar la licencia del modelo exacto.'
}
export const MUSIC_PROVIDER_CAPABILITIES: Record<MusicProviderId, ProviderDefinition> = {
  suno: {
    id: 'suno', label: 'Suno API (histórico)', mode: 'async',
    config: { required: ['API_KEY'] },
    operations: { callback: true, vocals: 'model-dependent', instrumental: 'yes', textToMusic: 'yes' },
    durationSeconds: { configurable: false, note: 'La duración la decide el modelo' }, outputFormats: ['mp3', 'wav'],
    rights: unknownRights('Términos del proveedor Suno'),
    limitations: ['Proveedor histórico; revisar disponibilidad del endpoint y términos actuales.', 'No asumir licencia comercial sin evidencia por resultado.'],
  },
  replicate: {
    id: 'replicate', label: 'Replicate', mode: 'async',
    config: { required: ['REPLICATE_API_TOKEN', 'REPLICATE_ACE_STEP_MODEL'] },
    operations: { callback: true, vocals: 'model-dependent', instrumental: 'yes', textToMusic: 'yes' },
    durationSeconds: { configurable: true, min: 5, max: 120 }, outputFormats: ['wav', 'mp3'],
    rights: unknownRights('Licencia del modelo configurado en Replicate'),
    limitations: ['La entrada y capacidades dependen de la versión del modelo.', 'El proveedor puede aplicar límites y costes propios.'],
  },
  fal: {
    id: 'fal', label: 'fal.ai', mode: 'async',
    config: { required: ['FAL_KEY', 'FAL_ACE_STEP_MODEL'] },
    operations: { callback: true, vocals: 'model-dependent', instrumental: 'yes', textToMusic: 'yes' },
    durationSeconds: { configurable: true, min: 5, max: 120 }, outputFormats: ['wav', 'mp3'],
    rights: unknownRights('Licencia del modelo configurado en fal.ai'),
    limitations: ['El slug y esquema de entrada deben corresponder al modelo elegido.', 'Disponibilidad y precio dependen del proveedor.'],
  },
  huggingface: {
    id: 'huggingface', label: 'Hugging Face Inference', mode: 'sync',
    config: { required: ['HUGGINGFACEHUB_API_TOKEN'] },
    operations: { callback: false, vocals: 'no', instrumental: 'yes', textToMusic: 'yes' },
    durationSeconds: { configurable: true, min: 5, max: 30 }, outputFormats: ['wav'],
    rights: musicGenRights,
    limitations: ['MusicGen genera principalmente instrumentales.', 'El endpoint puede responder 503 mientras carga el modelo.', 'Revisar la licencia del modelo exacto.'],
  },
  local: {
    id: 'local', label: 'Servidor musical propio', mode: 'async',
    config: { required: ['LOCAL_MUSIC_API_URL'] },
    operations: { callback: true, vocals: 'model-dependent', instrumental: 'yes', textToMusic: 'yes' },
    durationSeconds: { configurable: true, min: 5, max: 120 }, outputFormats: ['wav'],
    rights: unknownRights('Licencia del modelo servido localmente'),
    limitations: ['La URL debe ser alcanzable desde el runtime de la aplicación.', 'El modelo desplegado debe declarar su licencia y capacidad real.'],
  },
  sonic: {
    id: 'sonic', label: 'TAMV Sonic Engine', mode: 'async',
    config: { required: ['TAMV_SONIC_ENGINE_URL', 'TAMV_SONIC_ENGINE_TOKEN'] },
    operations: { callback: true, vocals: 'no', instrumental: 'yes', textToMusic: 'yes' },
    durationSeconds: { configurable: true, min: 5, max: 120 }, outputFormats: ['wav'],
    rights: musicGenRights,
    limitations: ['El adaptador inicial ejecuta Transformers/MusicGen; no implica integración de AudioCraft, Stable Audio, Diffusers o Magenta.', 'Redis, worker y S3 privado deben estar operativos.', 'El callback necesita GENERATOR_CALLBACK_SECRET y host allowlisted.'],
  },
}
export interface ProviderInventoryItem extends ProviderDefinition {
  active: boolean; configured: boolean; ready: boolean; missing: string[]; blockers: string[]
}
export interface EngineInventoryItem { label: string; detail: string; available: boolean; missing: string[]; operations?: readonly string[] }
export interface CapabilityInventory {
  activeProvider: MusicProviderId; activeProviderRequested: string | null; activeProviderSupported: boolean
  generatedAt: string; providers: ProviderInventoryItem[]
  engines: { remoteAudioCore: EngineInventoryItem; wavEditing: EngineInventoryItem; musicgenQueue: EngineInventoryItem; stemSeparation: EngineInventoryItem }
}
export function isProductionEnv(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL_ENV === 'production' || env.NODE_ENV === 'production' || env.PLAY_AND_GO_ENV === 'production'
}
export function storageConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.AWS_ENDPOINT_URL_S3?.trim())
}
export function getStemServiceConfig(env: Record<string, string | undefined> = process.env) {
  const url = env.STEM_SEPARATION_URL?.trim() || null
  const token = env.STEM_SEPARATION_TOKEN?.trim() || null
  const missing = [!url ? 'STEM_SEPARATION_URL' : null, !token ? 'STEM_SEPARATION_TOKEN' : null].filter((value): value is string => Boolean(value))
  const configured = missing.length === 0
  return { configured, url, token, missing, available: configured, operations: configured ? ['separate-4-stems'] : [] }
}
export function resolveActiveProvider(env: Record<string, string | undefined> = process.env):
  { supported: true; id: MusicProviderId; requested: string | null } |
  { supported: false; id: MusicProviderId; requested: string | null; reason: string } {
  const requested = env.MUSIC_PROVIDER?.trim().toLowerCase() || null
  const configured = (id: MusicProviderId) => MUSIC_PROVIDER_CAPABILITIES[id].config.required.every((key) => Boolean(env[key]?.trim()))
  if (requested) {
    if (!(requested in MUSIC_PROVIDER_CAPABILITIES)) return { supported: false, id: 'local', requested, reason: 'unsupported_provider' }
    const id = requested as MusicProviderId
    if (!configured(id)) return { supported: false, id, requested, reason: 'provider_not_configured' }
    return { supported: true, id, requested }
  }
  const precedence: MusicProviderId[] = ['sonic', 'suno', 'replicate', 'fal', 'huggingface', 'local']
  const id = precedence.find(configured)
  return id ? { supported: true, id, requested: null } : { supported: false, id: 'local', requested: null, reason: 'no_provider_configured' }
}
export function getProviderRights(provider: MusicProviderId, env: Record<string, string | undefined> = process.env): ProviderRightsProfile {
  if (provider === 'sonic' || provider === 'huggingface') {
    const model = provider === 'sonic' ? env.TAMV_SONIC_MUSICGEN_MODEL?.trim() : env.HUGGINGFACE_MUSIC_MODEL?.trim()
    const license = env.TAMV_SONIC_MODEL_LICENSE?.trim()
    if (license) return { ...musicGenRights, licenseName: license, commercialUse: env.TAMV_SONIC_COMMERCIAL_USE === 'allowed' ? 'allowed' : 'unknown', note: 'Licencia declarada por configuración; verifica sus términos y conserva evidencia del modelo exacto.' }
    return { ...musicGenRights, licenseName: 'Modelo ' + (model || 'facebook/musicgen-small') + ' — licencia por verificar' }
  }
  return MUSIC_PROVIDER_CAPABILITIES[provider].rights
}
export function getCapabilityInventory(env: Record<string, string | undefined> = process.env): CapabilityInventory {
  const selection = resolveActiveProvider(env)
  const activeProvider = selection.id
  const appUrl = env.NEXT_PUBLIC_APP_URL?.trim() || env.BETTER_AUTH_URL?.trim() || ''
  const production = isProductionEnv(env)
  const appUrlSafe = (() => { try { const u = new URL(appUrl); return u.protocol === 'https:' && !['localhost', '127.0.0.1', '0.0.0.0', '::1'].includes(u.hostname.toLowerCase()) } catch { return false } })()
  const storageReady = storageConfigured(env)
  const callbackSecretReady = Boolean(env.GENERATOR_CALLBACK_SECRET?.trim())
  const providers = (Object.keys(MUSIC_PROVIDER_CAPABILITIES) as MusicProviderId[]).map((id): ProviderInventoryItem => {
    const definition = MUSIC_PROVIDER_CAPABILITIES[id]
    const missing = definition.config.required.filter((key) => !env[key]?.trim())
    const callbackMissing = definition.operations.callback && !callbackSecretReady ? ['GENERATOR_CALLBACK_SECRET'] : []
    const urlMissing = definition.operations.callback && !appUrl ? ['NEXT_PUBLIC_APP_URL'] : []
    const unsafeProviderUrl = production && (
      (id === 'local' && (() => { try { const u = new URL(env.LOCAL_MUSIC_API_URL || ''); return u.protocol !== 'https:' || ['localhost', '127.0.0.1', '0.0.0.0', '::1'].includes(u.hostname.toLowerCase()) } catch { return true } })()) ||
      (id === 'sonic' && (() => { try { const u = new URL(env.TAMV_SONIC_ENGINE_URL || ''); return u.protocol !== 'https:' || ['localhost', '127.0.0.1', '0.0.0.0', '::1'].includes(u.hostname.toLowerCase()) } catch { return true } })())
    )
    const safetyBlockers = unsafeProviderUrl ? [id === 'sonic' ? 'TAMV_SONIC_ENGINE_URL must be HTTPS in production' : 'LOCAL_MUSIC_API_URL must be HTTPS in production'] : []
    const blockers = [...missing, ...callbackMissing, ...urlMissing, ...safetyBlockers]
    const configured = missing.length === 0
    const ready = configured && callbackMissing.length === 0 && urlMissing.length === 0 && safetyBlockers.length === 0 && storageReady && (!production || appUrlSafe)
    return { ...definition, active: id === activeProvider, configured, ready, missing, blockers }
  })
  const stems = getStemServiceConfig(env)
  const coreMissing = [!env.TAMV_AUDIO_CORE_URL?.trim() ? 'TAMV_AUDIO_CORE_URL' : null, !env.TAMV_AUDIO_CORE_TOKEN?.trim() ? 'TAMV_AUDIO_CORE_TOKEN' : null].filter((value): value is string => Boolean(value))
  const queueMissing = [!env.AUDIO_QUEUE_GATEWAY_URL?.trim() ? 'AUDIO_QUEUE_GATEWAY_URL' : null, !env.GATEWAY_INTERNAL_TOKEN?.trim() ? 'GATEWAY_INTERNAL_TOKEN' : null].filter((value): value is string => Boolean(value))
  const storageMissing = storageReady ? [] : ['AWS_ENDPOINT_URL_S3']
  return {
    activeProvider, activeProviderRequested: selection.requested, activeProviderSupported: selection.supported,
    generatedAt: new Date().toISOString(), providers,
    engines: {
      remoteAudioCore: { label: 'TAMV AudioCore', detail: 'Análisis DSP remoto y nativo.', available: coreMissing.length === 0, missing: coreMissing },
      wavEditing: { label: 'Edición y almacenamiento WAV', detail: 'Persistencia privada de audio y artefactos.', available: storageReady, missing: storageMissing, operations: WAV_EDITING_OPERATIONS },
      musicgenQueue: { label: 'MusicGen asíncrono', detail: 'Cola duradera de generación fuera de Vercel.', available: queueMissing.length === 0, missing: queueMissing },
      stemSeparation: { label: 'Separación de stems (Demucs)', detail: 'Servicio privado de separación de fuentes.', available: stems.configured, missing: stems.missing },
    },
  }
}
export function getMusicCapabilities() {
  const inventory = getCapabilityInventory()
  const features: MusicCapability[] = [
    { id: 'complete-song', name: 'Canciones completas', status: inventory.activeProviderSupported ? 'partial' : 'provider_required', layer: 'provider', description: 'La ruta asíncrona existe; disponibilidad y calidad dependen del proveedor.' },
    { id: 'text-to-music', name: 'Texto a música', status: inventory.activeProviderSupported ? 'partial' : 'provider_required', layer: 'provider', description: 'Generación condicionada por texto; no existe equivalencia universal entre modelos.' },
    { id: 'singing-voice', name: 'Voces cantadas', status: 'provider_required', layer: 'provider', description: 'Depende del modelo seleccionado y de sus capacidades reales.' },
    { id: 'multilingual', name: 'Generación multilingüe', status: 'partial', layer: 'provider', description: 'Los idiomas soportados deben validarse por modelo.' },
    { id: 'lyrics', name: 'Letras', status: 'partial', layer: 'server', description: 'Se admiten letras de usuario; generación automática no es universal.' },
    { id: 'genre-control', name: 'Control de género', status: 'implemented', layer: 'browser', description: 'Catálogo local de perfiles y arreglos deterministas.' },
    { id: 'tempo-rhythm', name: 'Tempo y ritmo', status: 'implemented', layer: 'browser', description: 'El compositor local admite BPM; no garantiza BPM exacto en audio remoto.' },
    { id: 'instrumental', name: 'Instrumentales', status: 'partial', layer: 'browser', description: 'El sintetizador local crea instrumentales; generación avanzada depende de modelo.' },
    { id: 'stems', name: 'Separación de stems', status: inventory.engines.stemSeparation.available ? 'partial' : 'not_implemented', layer: 'provider', description: 'Disponible sólo cuando el servicio privado está configurado.' },
    { id: 'remix', name: 'Remix y variaciones', status: 'partial', layer: 'browser', description: 'Hay variaciones locales; remix semántico requiere modelo compatible.' },
    { id: 'section-edit', name: 'Edición por secciones', status: 'not_implemented', layer: 'provider', description: 'No hay editor no destructivo integrado.' },
    { id: 'extend-audio', name: 'Extensión de audio', status: 'partial', layer: 'provider', description: 'Sólo algunos modelos permiten continuación.' },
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
  const count = (state: MusicCapabilityStatus) => features.filter((feature) => feature.status === state).length
  return { schemaVersion: 1 as const, generatedAt: inventory.generatedAt, provider: { configured: inventory.activeProviderSupported, selected: inventory.activeProviderSupported ? inventory.activeProvider : null }, summary: { total: features.length, implemented: count('implemented'), partial: count('partial'), providerRequired: count('provider_required'), notImplemented: count('not_implemented') }, features }
}
