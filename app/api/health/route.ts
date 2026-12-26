import { NextResponse } from 'next/server'

import { getAppUrl } from '@/lib/app-url'
import { getCapabilityInventory, isProductionEnv, storageConfigured } from '@/lib/music/capabilities'
import { getRateLimitDiagnostics } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Estado operativo mínimo, sin secretos.
 *
 * `ok` significa que el proceso responde. `degraded` indica que faltan
 * dependencias necesarias para las capacidades de producción declaradas.
 * El inventario de proveedores sale de `lib/music/capabilities.ts`: la misma
 * fuente que usa el estudio para habilitar controles. Solo se publica
 * presencia/configuración, nunca valores, IDs, correos ni claves.
 */
export async function GET(request: Request) {
  const neonDatabase = Boolean(process.env.DATABASE_URL?.trim())
  const betterAuthSecret = Boolean((process.env.BETTER_AUTH_SECRET?.trim().length ?? 0) >= 32)
  const neonStorage = storageConfigured()
  const rateLimit = getRateLimitDiagnostics()
  const production = isProductionEnv()

  const inventory = getCapabilityInventory()
  const activeProvider =
    inventory.providers.find((provider) => provider.id === inventory.activeProvider) ?? inventory.providers[0]
  const musicProvider = activeProvider.id
  const providerConfigured = inventory.activeProviderSupported && activeProvider.configured
  const providerNeedsCallback = activeProvider.operations.callback
  const musicProviderUrlProductionSafe = activeProvider.blockers.every((blocker) => !blocker.startsWith('LOCAL_MUSIC_API_URL') && !blocker.startsWith('TAMV_SONIC_ENGINE_URL'))
  const musicCallbackReady = !providerNeedsCallback || Boolean(process.env.GENERATOR_CALLBACK_SECRET?.trim())

  const effectiveAppUrl = getAppUrl(request)
  const canonicalAppUrlConfigured = Boolean(process.env.NEXT_PUBLIC_APP_URL?.trim())
  let appUrlConfigured = false
  let appUrlProductionSafe = false
  try {
    const appUrl = new URL(effectiveAppUrl)
    appUrlConfigured = appUrl.protocol === 'https:' || appUrl.protocol === 'http:'
    appUrlProductionSafe =
      appUrl.protocol === 'https:' &&
      !['localhost', '127.0.0.1', '0.0.0.0', '::1'].includes(appUrl.hostname.toLowerCase())
  } catch {
    // Un origen efectivo vacío o inválido se reporta como configuración ausente.
  }

  const voiceLocalConfigured = Boolean(
    process.env.VOICE_IDENTITY_URL?.trim() &&
      process.env.AUDIOCORE_INTERNAL_TOKEN?.trim() &&
      process.env.KOKORO_VOICE_ID?.trim(),
  )

  const checks = {
    appUrlConfigured,
    canonicalAppUrlConfigured,
    appUrlProductionSafe: !production || appUrlProductionSafe,
    neonDatabase,
    betterAuthSecret,
    neonStorage,
    stripe: Boolean(process.env.STRIPE_SECRET_KEY?.trim()),
    stripeWebhook: Boolean(process.env.STRIPE_WEBHOOK_SECRET?.trim()),
    generatorCallback: Boolean(process.env.GENERATOR_CALLBACK_SECRET?.trim()),
    musicProviderConfigured: providerConfigured,
    musicProviderUrlProductionSafe: !production || musicProviderUrlProductionSafe,
    musicCallbackReady,
    aiAgent: Boolean(process.env.AI_AGENT_API_KEY?.trim()),
    audioCore: inventory.engines.remoteAudioCore.available,
    voiceLocalConfigured,
    voiceGatewayFallback: true,
    rateLimitDistributed: rateLimit.distributed,
  }

  const serverMusicGenerationReady =
    providerConfigured &&
    musicCallbackReady &&
    neonStorage &&
    (!providerNeedsCallback || appUrlConfigured) &&
    (!production || (appUrlProductionSafe && musicProviderUrlProductionSafe))
  const degraded =
    !checks.appUrlConfigured ||
    (production && (!checks.canonicalAppUrlConfigured || !appUrlProductionSafe || !musicProviderUrlProductionSafe)) ||
    !checks.neonDatabase ||
    !checks.betterAuthSecret ||
    !checks.neonStorage ||
    !checks.stripe ||
    !checks.stripeWebhook ||
    !serverMusicGenerationReady ||
    !checks.rateLimitDistributed

  const response = NextResponse.json(
    {
      service: 'play-and-go',
      ok: true,
      degraded,
      checks,
      capabilities: {
        localMusic: true,
        externalMusic: true,
        externalMusicReady: serverMusicGenerationReady,
        configuredMusicProvider: musicProvider,
        providerSupported: inventory.activeProviderSupported,
        operations: activeProvider.operations,
        providers: inventory.providers.map((provider) => ({
          id: provider.id,
          label: provider.label,
          mode: provider.mode,
          active: provider.active,
          configured: provider.configured,
          ready: provider.ready,
          missing: provider.missing,
          blockers: provider.blockers,
          supportsVocals: provider.operations.vocals,
          commercialUse: provider.rights.commercialUse,
        })),
        engines: Object.fromEntries(
          Object.entries(inventory.engines).map(([key, engine]) => [key, { available: engine.available, missing: engine.missing }]),
        ),
      },
      rateLimit: {
        mode: rateLimit.mode,
        environment: rateLimit.environment,
        production: rateLimit.production,
        reason: rateLimit.reason,
        metrics: rateLimit.metrics,
      },
      timestamp: new Date().toISOString(),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
  response.headers.set('X-Robots-Tag', 'noindex')
  return response
}
