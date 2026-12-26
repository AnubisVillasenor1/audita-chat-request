/**
 * Single source of truth for the AI music feature matrix exposed to the UI.
 *
 * Status means what this repository can substantiate today, not what a provider
 * might offer in marketing materials. Secrets are never returned to clients.
 */
export type MusicCapabilityStatus =
  | 'implemented'
  | 'partial'
  | 'provider_required'
  | 'not_implemented'

export interface MusicCapability {
  id: string
  name: string
  status: MusicCapabilityStatus
  layer: 'browser' | 'server' | 'provider' | 'legal' | 'operations'
  description: string
  dependency?: string
}

const providerConfigured = (): boolean => {
  const provider = process.env.MUSIC_PROVIDER?.trim().toLowerCase()
  if (provider === 'suno') return Boolean(process.env.API_KEY && process.env.SUNO_CALLBACK_SECRET)
  if (provider === 'replicate') return Boolean(process.env.REPLICATE_API_TOKEN && process.env.REPLICATE_ACE_STEP_MODEL)
  if (provider === 'fal') return Boolean(process.env.FAL_KEY && process.env.FAL_ACE_STEP_MODEL)
  if (provider === 'huggingface') return Boolean(process.env.HUGGINGFACEHUB_API_TOKEN && process.env.HUGGINGFACE_MUSIC_MODEL)
  if (provider === 'local') return Boolean(process.env.LOCAL_MUSIC_API_URL && process.env.LOCAL_MUSIC_API_KEY)
  return Boolean(
    process.env.API_KEY ||
    (process.env.REPLICATE_API_TOKEN && process.env.REPLICATE_ACE_STEP_MODEL) ||
    (process.env.FAL_KEY && process.env.FAL_ACE_STEP_MODEL) ||
    (process.env.HUGGINGFACEHUB_API_TOKEN && process.env.HUGGINGFACE_MUSIC_MODEL),
  )
}

export function getMusicCapabilities(): {
  schemaVersion: 1
  generatedAt: string
  provider: { configured: boolean; selected: string | null }
  summary: { total: number; implemented: number; partial: number; providerRequired: number; notImplemented: number }
  features: MusicCapability[]
} {
  const provider = process.env.MUSIC_PROVIDER?.trim().toLowerCase() || null
  const hasProvider = providerConfigured()

  const features: MusicCapability[] = [
    { id: 'complete-song', name: 'Canciones completas', status: hasProvider ? 'partial' : 'provider_required', layer: 'provider', description: 'La ruta de generación asíncrona existe; disponibilidad y calidad dependen del proveedor configurado.', dependency: 'Proveedor musical + callback + base de datos' },
    { id: 'text-to-music', name: 'Texto a música', status: hasProvider ? 'partial' : 'provider_required', layer: 'provider', description: 'El prompt llega a los adaptadores de generación; no hay contrato universal entre modelos.' },
    { id: 'singing-voice', name: 'Voces cantadas', status: hasProvider ? 'partial' : 'provider_required', layer: 'provider', description: 'Depende de que el modelo seleccionado admita voz; el motor Tone.js local no genera canto real.' },
    { id: 'multilingual', name: 'Generación multilingüe', status: hasProvider ? 'partial' : 'provider_required', layer: 'provider', description: 'No existe una matriz de idiomas validada para todos los proveedores.' },
    { id: 'lyrics', name: 'Letras y estructura lírica', status: 'partial', layer: 'server', description: 'La API admite letras suministradas por el usuario; generación y evaluación lírica automáticas no son universales.' },
    { id: 'genre-control', name: 'Control de género', status: 'implemented', layer: 'browser', description: 'Catálogo local de perfiles de género y selección determinista de arreglos.' },
    { id: 'tempo-rhythm', name: 'Tempo y ritmo', status: 'implemented', layer: 'browser', description: 'El compositor local admite BPM y perfiles rítmicos; no garantiza control exacto del audio remoto.' },
    { id: 'instrumental', name: 'Composición instrumental', status: 'partial', layer: 'browser', description: 'El sintetizador local produce instrumentales; modelos externos pueden producir audio más complejo.' },
    { id: 'stems', name: 'Separación de stems', status: 'not_implemented', layer: 'provider', description: 'No hay un contrato integrado y comprobado de separación de stems en la API principal.' },
    { id: 'remix', name: 'Remix y variaciones', status: 'partial', layer: 'browser', description: 'El compositor determinista puede variar semillas y arreglos; remix semántico de audio requiere un modelo compatible.' },
    { id: 'section-edit', name: 'Edición por secciones', status: 'not_implemented', layer: 'provider', description: 'No se ha verificado edición no destructiva por sección con persistencia de versiones.' },
    { id: 'extend-audio', name: 'Extensión de audio', status: 'partial', layer: 'provider', description: 'Algunos proveedores/modelos admiten continuación; no hay contrato común garantizado.' },
    { id: 'audio-reference', name: 'Audio de referencia', status: 'not_implemented', layer: 'provider', description: 'No existe un flujo completo validado de carga, análisis, autorización y conditioning.' },
    { id: 'exports', name: 'Exportación de audio', status: 'partial', layer: 'server', description: 'El proveedor puede devolver una URL de audio; formatos, stems y calidad de exportación varían.' },
    { id: 'multitrack', name: 'Edición multipista', status: 'partial', layer: 'browser', description: 'El motor local tiene capas y controles de pista; no equivale a un DAW multipista completo con exportación consolidada.' },
    { id: 'mastering', name: 'Masterización', status: 'partial', layer: 'browser', description: 'Hay procesamiento de mezcla local; loudness/true-peak conformes y masterización certificada no están demostrados.' },
    { id: 'video-sync', name: 'Sincronización con vídeo', status: 'not_implemented', layer: 'browser', description: 'No se ha implementado un editor de timeline de vídeo con sincronización musical.' },
    { id: 'soundtrack', name: 'Bandas sonoras narrativas', status: 'partial', layer: 'browser', description: 'El planificador produce estructuras y perfiles; no analiza automáticamente escenas de vídeo.' },
    { id: 'voice-conversion', name: 'Conversión vocal', status: 'not_implemented', layer: 'provider', description: 'No hay adaptador integrado y verificado para conversión de voz con consentimiento.' },
    { id: 'midi', name: 'MIDI editable', status: 'partial', layer: 'browser', description: 'El compositor trabaja con eventos/notas internos; no se ha verificado exportación MIDI estándar.' },
    { id: 'commercial-rights', name: 'Licencias de uso comercial', status: 'partial', layer: 'legal', description: 'Hay documentación y controles de acceso; falta vincular la licencia del proveedor a cada resultado y recibo de derechos.' },
    { id: 'ip-provenance', name: 'Trazabilidad de derechos', status: 'partial', layer: 'legal', description: 'Los registros de canción no son todavía un expediente completo de procedencia, consentimiento y licencia por artefacto.' },
    { id: 'library-collaboration', name: 'Biblioteca y colaboración', status: 'partial', layer: 'server', description: 'Existe persistencia de canciones por usuario; colaboración multiusuario/versionado no se considera completa.' },
    { id: 'api-integration', name: 'API e integración', status: 'implemented', layer: 'server', description: 'Existen rutas Next.js para generar, consultar estado y recibir callbacks firmados; la cobertura depende de configuración.' },
    { id: 'cost-controls', name: 'Cuotas y control de costes', status: 'partial', layer: 'operations', description: 'Hay reserva de cupo y devolución ante fallos; falta medición uniforme de coste real por proveedor y por resultado utilizable.' },
  ]

  const count = (status: MusicCapabilityStatus) => features.filter((feature) => feature.status === status).length
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    provider: { configured: hasProvider, selected: provider },
    summary: {
      total: features.length,
      implemented: count('implemented'),
      partial: count('partial'),
      providerRequired: count('provider_required'),
      notImplemented: count('not_implemented'),
    },
    features,
  }
}
