import type { MusicProviderId } from '@/lib/music/types'

/**
 * Inventario único de capacidades musicales.
 *
 * Es la única fuente de verdad para tres consumidores que antes repetían
 * suposiciones por separado: el selector de proveedor (`providers/index.ts`),
 * el diagnóstico operativo (`/api/health`) y los controles del estudio.
 * Cada campo describe una operación que el código implementa de verdad; lo
 * que depende del modelo o de credenciales se declara como tal en lugar de
 * prometerse.
 */

export type SupportLevel = 'yes' | 'no' | 'model-dependent'
export type MusicProviderMode = 'sync' | 'async'
export type CallbackVerification = 'signed-url-ticket' | 'signed-url-and-body-hmac' | 'none'
export type CommercialUse = 'allowed' | 'restricted' | 'unknown'

export interface ProviderRightsProfile {
  licenseName: string
  licenseUrl: string | null
  commercialUse: CommercialUse
  consent: 'not-required' | 'lyrics-declaration'
  note: string
}

export interface ProviderCapabilityProfile {
  id: MusicProviderId
  label: string
  mode: MusicProviderMode
  operations: {
    generate: boolean
    instrumental: SupportLevel
    vocals: SupportLevel
    lyrics: SupportLevel
    callback: boolean
    polling: boolean
    retryFromPlatform: boolean
    serverSideEdit: boolean
    stems: boolean
  }
  durationSeconds: {
    configurable: boolean
    min: number | null
    max: number | null
    note: string | null
  }
  outputFormats: string[]
  callback: {
    verification: CallbackVerification
    replayProtection: 'one-time-ticket'
    note: string
  }
  config: {
    required: string[]
    optional: string[]
  }
  rights: ProviderRightsProfile
  limitations: string[]
}

const SUPPORTED_PROVIDERS: readonly MusicProviderId[] = ['huggingface', 'replicate', 'fal', 'local', 'suno']

export const MUSIC_PROVIDER_CAPABILITIES: Record<MusicProviderId, ProviderCapabilityProfile> = {
  suno: {
    id: 'suno',
    label: 'Suno (sunoapi.org)',
    mode: 'async',
    operations: {
      generate: true,
      instrumental: 'yes',
      vocals: 'yes',
      lyrics: 'yes',
      callback: true,
      polling: false,
      retryFromPlatform: true,
      serverSideEdit: false,
      stems: false,
    },
    durationSeconds: { configurable: false, min: null, max: null, note: 'La duración la decide el proveedor.' },
    outputFormats: ['mp3'],
    callback: {
      verification: 'signed-url-ticket',
      replayProtection: 'one-time-ticket',
      note: 'Proveedor histórico: no firma sus callbacks; la URL entregada lleva firma, caducidad y nonce de un solo uso.',
    },
    config: { required: ['API_KEY'], optional: ['SUNO_API_URL'] },
    rights: {
      licenseName: 'Términos de Suno y del plan contratado',
      licenseUrl: 'https://suno.com/terms',
      commercialUse: 'unknown',
      consent: 'lyrics-declaration',
      note: 'El uso comercial depende del plan y de los términos vigentes del proveedor; verifícalos antes de publicar.',
    },
    limitations: [
      'Proveedor en desuso (sunset): se conserva por compatibilidad con despliegues que ya usan API_KEY.',
      'No expone edición por secciones ni stems desde esta integración.',
    ],
  },
  replicate: {
    id: 'replicate',
    label: 'Replicate',
    mode: 'async',
    operations: {
      generate: true,
      instrumental: 'model-dependent',
      vocals: 'model-dependent',
      lyrics: 'model-dependent',
      callback: true,
      polling: false,
      retryFromPlatform: true,
      serverSideEdit: false,
      stems: false,
    },
    durationSeconds: { configurable: true, min: 5, max: 120, note: 'El modelo elegido puede recortar el rango.' },
    outputFormats: ['model-dependent'],
    callback: {
      verification: 'signed-url-ticket',
      replayProtection: 'one-time-ticket',
      note: 'Webhook con URL firmada + ticket de un solo uso; el identificador de la predicción debe coincidir con la canción.',
    },
    config: { required: ['REPLICATE_API_TOKEN', 'REPLICATE_ACE_STEP_MODEL'], optional: [] },
    rights: {
      licenseName: 'Licencia del modelo elegido en Replicate',
      licenseUrl: 'https://replicate.com/docs/topics/model-licensing',
      commercialUse: 'unknown',
      consent: 'lyrics-declaration',
      note: 'Cada modelo tiene su propia licencia; el registro guarda el modelo usado para que puedas verificarla.',
    },
    limitations: ['No se consulta el estado de la predicción por polling; el resultado llega por webhook.'],
  },
  fal: {
    id: 'fal',
    label: 'fal.ai',
    mode: 'async',
    operations: {
      generate: true,
      instrumental: 'model-dependent',
      vocals: 'model-dependent',
      lyrics: 'model-dependent',
      callback: true,
      polling: false,
      retryFromPlatform: true,
      serverSideEdit: false,
      stems: false,
    },
    durationSeconds: { configurable: true, min: 5, max: 120, note: 'El modelo elegido puede recortar el rango.' },
    outputFormats: ['model-dependent'],
    callback: {
      verification: 'signed-url-ticket',
      replayProtection: 'one-time-ticket',
      note: 'Webhook con URL firmada + ticket de un solo uso; request_id debe coincidir con la canción.',
    },
    config: { required: ['FAL_KEY', 'FAL_ACE_STEP_MODEL'], optional: [] },
    rights: {
      licenseName: 'Licencia del modelo elegido en fal.ai',
      licenseUrl: 'https://fal.ai/docs',
      commercialUse: 'unknown',
      consent: 'lyrics-declaration',
      note: 'Cada modelo tiene su propia licencia; el registro guarda el modelo usado para que puedas verificarla.',
    },
    limitations: ['No se consulta la cola por polling; el resultado llega por webhook.'],
  },
  huggingface: {
    id: 'huggingface',
    label: 'Hugging Face Inference (MusicGen)',
    mode: 'sync',
    operations: {
      generate: true,
      instrumental: 'yes',
      vocals: 'no',
      lyrics: 'no',
      callback: false,
      polling: false,
      retryFromPlatform: true,
      serverSideEdit: false,
      stems: false,
    },
    durationSeconds: { configurable: true, min: 5, max: 30, note: 'MusicGen-small se limita a 30 s por petición.' },
    outputFormats: ['wav'],
    callback: {
      verification: 'none',
      replayProtection: 'one-time-ticket',
      note: 'Es síncrono: devuelve el WAV en la misma respuesta y se guarda en almacenamiento privado.',
    },
    config: { required: ['HUGGINGFACEHUB_API_TOKEN'], optional: ['HUGGINGFACE_MUSIC_MODEL'] },
    rights: {
      licenseName: 'Licencia del modelo de Hugging Face',
      licenseUrl: 'https://huggingface.co/facebook/musicgen-small',
      commercialUse: 'unknown',
      consent: 'not-required',
      note: 'La licencia depende del modelo; MusicGen de Meta se distribuye con CC-BY-NC-4.0 (no comercial).',
    },
    limitations: ['Genera instrumentales; no sintetiza voz cantada.', 'El modelo por defecto (MusicGen-small) es no comercial.'],
  },
  local: {
    id: 'local',
    label: 'Servidor propio (music-engine)',
    mode: 'async',
    operations: {
      generate: true,
      instrumental: 'yes',
      vocals: 'model-dependent',
      lyrics: 'model-dependent',
      callback: true,
      polling: false,
      retryFromPlatform: true,
      serverSideEdit: false,
      stems: false,
    },
    durationSeconds: { configurable: true, min: 5, max: 120, note: 'El servidor incluido recorta a 30 s.' },
    outputFormats: ['wav'],
    callback: {
      verification: 'signed-url-and-body-hmac',
      replayProtection: 'one-time-ticket',
      note: 'URL firmada + ticket de un solo uso y, cuando hay GENERATOR_CALLBACK_SECRET, HMAC del cuerpo.',
    },
    config: {
      required: ['LOCAL_MUSIC_API_URL'],
      optional: ['LOCAL_MUSIC_API_KEY', 'LOCAL_MUSIC_MODEL', 'MUSIC_MODEL'],
    },
    rights: {
      licenseName: 'Licencia de los pesos instalados en el servidor propio',
      licenseUrl: null,
      commercialUse: 'unknown',
      consent: 'lyrics-declaration',
      note: 'Depende de los pesos instalados (Ace-Step, YuE, DiffRhythm…). Verifica la licencia del modelo antes de uso comercial.',
    },
    limitations: [
      'El servidor incluido en el repositorio genera un WAV de prueba determinista; la inferencia real requiere pesos y runtime GPU.',
      'Debe exponerse por HTTPS fuera de localhost en producción.',
    ],
  },
}

export function isProductionEnv(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL_ENV === 'production' || env.PLAY_AND_GO_ENV === 'production'
}

export function storageConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(
    env.AWS_ENDPOINT_URL_S3?.trim() &&
      env.AWS_REGION?.trim() &&
      env.AWS_ACCESS_KEY_ID?.trim() &&
      env.AWS_SECRET_ACCESS_KEY?.trim(),
  )
}

export interface StemServiceConfig {
  url: string | null
  token: string | null
  configured: boolean
  missing: string[]
}

/**
 * Servicio privado de separación en stems (Demucs, MIT).
 * La app no separa audio por sí sola: sin URL y token el control queda apagado.
 */
export function getStemServiceConfig(env: Record<string, string | undefined> = process.env): StemServiceConfig {
  const url = env.STEM_SEPARATION_URL?.trim() || null
  const token = env.STEM_SEPARATION_TOKEN?.trim() || null
  const missing: string[] = []
  if (!url) missing.push('STEM_SEPARATION_URL')
  if (!token) missing.push('STEM_SEPARATION_TOKEN')
  return { url, token, configured: missing.length === 0, missing }
}

/**
 * Precedencia única de proveedor activo. `providers/index.ts` la usa para
 * ejecutar y el inventario para reportar: ambos no pueden discrepar.
 */
export function resolveActiveProvider(env: Record<string, string | undefined> = process.env): {
  id: MusicProviderId
  requested: string
  supported: boolean
} {
  const explicit = env.MUSIC_PROVIDER?.trim().toLowerCase()
  if (explicit) {
    if ((SUPPORTED_PROVIDERS as readonly string[]).includes(explicit)) {
      return { id: explicit as MusicProviderId, requested: explicit, supported: true }
    }
    return { id: 'local', requested: explicit, supported: false }
  }
  if (env.API_KEY) return { id: 'suno', requested: 'auto', supported: true }
  if (env.LOCAL_MUSIC_API_URL) return { id: 'local', requested: 'auto', supported: true }
  if (env.HUGGINGFACEHUB_API_TOKEN) return { id: 'huggingface', requested: 'auto', supported: true }
  if (env.REPLICATE_API_TOKEN) return { id: 'replicate', requested: 'auto', supported: true }
  if (env.FAL_KEY) return { id: 'fal', requested: 'auto', supported: true }
  return { id: 'local', requested: 'auto', supported: true }
}

/** Derechos efectivos: algunos dependen del modelo configurado, no sólo del proveedor. */
export function getProviderRights(
  id: MusicProviderId,
  env: Record<string, string | undefined> = process.env,
): ProviderRightsProfile {
  if (id === 'huggingface') {
    const model = env.HUGGINGFACE_MUSIC_MODEL?.trim() || 'facebook/musicgen-small'
    if (/^facebook\/musicgen/i.test(model)) {
      return {
        licenseName: `CC-BY-NC-4.0 (${model})`,
        licenseUrl: `https://huggingface.co/${model}`,
        commercialUse: 'restricted',
        consent: 'not-required',
        note: 'Los pesos de MusicGen de Meta son no comerciales. Para uso comercial elige un modelo con licencia compatible.',
      }
    }
    return {
      licenseName: `Licencia del modelo ${model}`,
      licenseUrl: `https://huggingface.co/${model}`,
      commercialUse: 'unknown',
      consent: 'not-required',
      note: 'Verifica la licencia del modelo configurado antes de publicar o monetizar.',
    }
  }
  return MUSIC_PROVIDER_CAPABILITIES[id].rights
}

export interface ProviderReadiness {
  id: MusicProviderId
  configured: boolean
  missing: string[]
  blockers: string[]
  needsCallback: boolean
  callbackReady: boolean
  urlProductionSafe: boolean
  ready: boolean
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1'
}

export function getProviderReadiness(
  id: MusicProviderId,
  env: Record<string, string | undefined> = process.env,
  production = isProductionEnv(env),
): ProviderReadiness {
  const profile = MUSIC_PROVIDER_CAPABILITIES[id]
  const missing = profile.config.required.filter((name) => !env[name]?.trim())
  const needsCallback = profile.operations.callback
  const callbackReady = !needsCallback || Boolean(env.GENERATOR_CALLBACK_SECRET?.trim())
  let urlProductionSafe = true
  if (id === 'local') {
    urlProductionSafe = false
    try {
      const url = new URL(env.LOCAL_MUSIC_API_URL?.trim() || '')
      urlProductionSafe = url.protocol === 'https:' && !isLoopbackHost(url.hostname)
    } catch {
      urlProductionSafe = false
    }
  }
  const blockers = [...missing]
  if (!callbackReady) blockers.push('GENERATOR_CALLBACK_SECRET')
  if (production && !urlProductionSafe) blockers.push('LOCAL_MUSIC_API_URL (HTTPS público)')
  return {
    id,
    configured: missing.length === 0,
    missing,
    blockers,
    needsCallback,
    callbackReady,
    urlProductionSafe,
    ready: blockers.length === 0,
  }
}

export interface StudioEngineCapability {
  available: boolean
  label: string
  detail: string
  missing: string[]
  operations: string[]
}

export interface ProviderInventoryEntry extends ProviderCapabilityProfile {
  rights: ProviderRightsProfile
  configured: boolean
  ready: boolean
  missing: string[]
  blockers: string[]
  active: boolean
}

export interface CapabilityInventory {
  generatedAt: string
  activeProvider: MusicProviderId
  activeProviderRequested: string
  activeProviderSupported: boolean
  providers: ProviderInventoryEntry[]
  engines: {
    localBrowser: StudioEngineCapability
    wavEditing: StudioEngineCapability
    musicgenQueue: StudioEngineCapability
    remoteAudioCore: StudioEngineCapability
    stemSeparation: StudioEngineCapability
    rightsRegistry: StudioEngineCapability
  }
}

export const WAV_EDIT_OPERATIONS = ['trim', 'gain', 'normalize', 'fadeIn', 'fadeOut', 'export-wav'] as const

export function getCapabilityInventory(env: Record<string, string | undefined> = process.env): CapabilityInventory {
  const active = resolveActiveProvider(env)
  const production = isProductionEnv(env)
  const providers: ProviderInventoryEntry[] = SUPPORTED_PROVIDERS.map((id) => {
    const readiness = getProviderReadiness(id, env, production)
    return {
      ...MUSIC_PROVIDER_CAPABILITIES[id],
      rights: getProviderRights(id, env),
      configured: readiness.configured,
      ready: readiness.ready,
      missing: readiness.missing,
      blockers: readiness.blockers,
      active: id === active.id,
    }
  })

  const storageReady = storageConfigured(env)
  const queueMissing = ['AUDIO_QUEUE_GATEWAY_URL', 'GATEWAY_INTERNAL_TOKEN'].filter((name) => !env[name]?.trim())
  const audioCoreReady = Boolean(env.TAMV_AUDIO_CORE_URL?.trim())
  const stems = getStemServiceConfig(env)

  return {
    generatedAt: new Date().toISOString(),
    activeProvider: active.id,
    activeProviderRequested: active.requested,
    activeProviderSupported: active.supported,
    providers,
    engines: {
      localBrowser: {
        available: true,
        label: 'Motor local en el navegador',
        detail: 'Compone, renderiza y exporta WAV en tu equipo sin consumir el cupo del proveedor.',
        missing: [],
        operations: ['compose', 'render', 'preview', 'export-wav'],
      },
      wavEditing: {
        available: storageReady,
        label: 'Edición y versiones WAV',
        detail: storageReady
          ? 'Recorta, ajusta ganancia, normaliza y aplica fundidos; cada cambio crea una versión privada.'
          : 'Necesita el almacenamiento privado de objetos para guardar versiones.',
        missing: storageReady ? [] : ['AWS_ENDPOINT_URL_S3', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'],
        operations: [...WAV_EDIT_OPERATIONS],
      },
      musicgenQueue: {
        available: queueMissing.length === 0,
        label: 'MusicGen en cola (worker)',
        detail:
          queueMissing.length === 0
            ? 'Generación instrumental remota con reintentos persistentes en BullMQ y Postgres.'
            : 'El worker no está conectado desde esta app; el control queda desactivado.',
        missing: queueMissing,
        operations: ['generate-instrumental', 'persistent-retry', 'private-storage', 'spectral-analysis'],
      },
      remoteAudioCore: {
        available: audioCoreReady,
        label: 'Análisis remoto AudioCore',
        detail: audioCoreReady
          ? 'El servicio AudioCore responderá análisis espectral; el navegador sigue analizando en local.'
          : 'Sin TAMV_AUDIO_CORE_URL el análisis disponible es el del navegador (FFT).',
        missing: audioCoreReady ? [] : ['TAMV_AUDIO_CORE_URL'],
        operations: ['analyse-spectrum', 'key-estimate', 'spectral-contrast'],
      },
      stemSeparation: {
        available: stems.configured,
        label: 'Separación en stems (Demucs)',
        detail: stems.configured
          ? 'Demucs (MIT) separa un WAV en voces, batería, bajo y otros en un servicio privado; cada stem se guarda como artefacto con su licencia.'
          : 'Sin STEM_SEPARATION_URL y STEM_SEPARATION_TOKEN no hay separación de fuentes; el control queda desactivado.',
        missing: stems.missing,
        operations: ['separate-4-stems', 'private-storage', 'rights-record'],
      },
      rightsRegistry: {
        available: true,
        label: 'Procedencia y derechos',
        detail: 'Cada resultado guarda proveedor, modelo, licencia, uso comercial y declaración de letra.',
        missing: [],
        operations: ['provenance', 'license', 'consent', 'commercial-terms'],
      },
    },
  }
}

/** Compatibilidad con el payload histórico de `/api/health`. */
export function activeProviderNeedsCallback(id: MusicProviderId): boolean {
  return MUSIC_PROVIDER_CAPABILITIES[id].operations.callback
}
