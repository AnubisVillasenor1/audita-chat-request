/**
 * Contratos estáticos del inventario de capacidades.
 *
 * Verifica que los cinco proveedores estén descritos, que la ejecución, el
 * diagnóstico y la interfaz lean la misma fuente, y que los controles del
 * estudio se desactiven cuando la capacidad no está lista.
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const files = Object.fromEntries(
  await Promise.all(
    Object.entries({
      capabilities: 'lib/music/capabilities.ts',
      providerIndex: 'lib/music/providers/index.ts',
      health: 'app/api/health/route.ts',
      capabilitiesRoute: 'app/api/capabilities/route.ts',
      studioPage: 'app/studio/page.tsx',
      studioPanel: 'components/studio-capabilities.tsx',
      composer: 'components/local-composer.tsx',
      queue: 'components/musicgen-queue-studio.tsx',
      migration: 'supabase/migrations/20261226090000_music_capability_persistence.sql',
    }).map(async ([key, path]) => [key, await readFile(new URL('../' + path, import.meta.url), 'utf8')]),
  ),
)

const providerIds = ['suno', 'replicate', 'fal', 'huggingface', 'local', 'sonic']

const checks = [
  [
    'el inventario declara todos los proveedores, incluido Sonic Engine',
    providerIds.every((id) => new RegExp(`^  ${id}: \\{`, 'm').test(files.capabilities)),
  ],
  [
    'cada proveedor declara operaciones, configuración, derechos y limitaciones',
    providerIds.every((id) => {
      const block = files.capabilities.split(`\n  ${id}: {`)[1] ?? ''
      return block.includes('operations:') && block.includes('config:') && block.includes('rights:') && block.includes('limitations:')
    }),
  ],
  [
    'Hugging Face es síncrono y sin callback; el resto usa callback',
    /id: 'huggingface'[\s\S]*?mode: 'sync'[\s\S]*?callback: false/.test(files.capabilities) &&
      providerIds.filter((id) => id !== 'huggingface').every((id) => {
        const block = files.capabilities.split(`\n  ${id}: {`)[1] ?? ''
        return /mode: 'async'/.test(block.slice(0, 400)) && /callback: true/.test(block)
      }),
  ],
  [
    'MusicGen de Meta se declara con uso comercial restringido (CC-BY-NC)',
    files.capabilities.includes('commercialUse: \'restricted\'') && files.capabilities.includes('CC-BY-NC-4.0'),
  ],
  [
    'la precedencia de proveedor vive en una sola función',
    files.capabilities.includes('export function resolveActiveProvider') &&
      files.providerIndex.includes('resolveActiveProvider(process.env)') &&
      !files.providerIndex.includes("if (process.env.API_KEY) return 'suno'"),
  ],
  [
    'el diagnóstico operativo usa el inventario y no duplica la autodetección',
    files.health.includes('getCapabilityInventory()') &&
      !files.health.includes("process.env.API_KEY") &&
      files.health.includes('providers: inventory.providers.map') &&
      files.health.includes('localMusic: true') &&
      files.health.includes('externalMusicReady'),
  ],
  [
    '/api/capabilities expone el inventario sin credenciales',
    files.capabilitiesRoute.includes('getCapabilityInventory()') &&
      files.capabilitiesRoute.includes("'Cache-Control': 'no-store'") &&
      !/process\.env\.[A-Z_]+\s*\}/.test(files.capabilitiesRoute),
  ],
  [
    'el estudio entrega el inventario a los controles',
    files.studioPage.includes('getCapabilityInventory()') &&
      files.studioPage.includes('<StudioCapabilities inventory={inventory}') &&
      files.studioPage.includes('<LocalComposer initialPrompt={initialPrompt} capabilities={composerCapabilities}') &&
      files.studioPage.includes('available={inventory.engines.musicgenQueue.available}'),
  ],
  [
    'el compositor desactiva «Con voces» si el proveedor no está listo',
    files.composer.includes('capabilities?.providerReady === false') &&
      files.composer.includes('if (capabilities && !capabilities.providerReady)') &&
      files.composer.includes('capabilities.providerBlockers.join'),
  ],
  [
    'la cola MusicGen se desactiva y explica qué falta',
    files.queue.includes('if (!available)') &&
      files.queue.includes('disabled={!available || busy || running') &&
      files.queue.includes('missing.join'),
  ],
  [
    'el panel muestra el estado real de cada motor y los stems dependen del servicio configurado',
    files.studioPanel.includes('inventory.engines') &&
      files.studioPanel.includes('Requiere configuración') &&
      files.capabilities.includes('stemSeparation') &&
      files.capabilities.includes('getStemServiceConfig') &&
      files.capabilities.includes('available: stems.configured'),
  ],
  [
    'el inventario declara qué operaciones de edición existen realmente',
    ['trim', 'gain', 'normalize', 'fadeIn', 'fadeOut', 'export-wav'].every((op) => files.capabilities.includes(`'${op}'`)),
  ],
]

let failures = 0
for (const [label, passed] of checks) {
  console.log((passed ? 'PASS ' : 'FAIL ') + label)
  if (!passed) failures += 1
}

assert.equal(failures, 0, failures + ' capability contract checks failed')
console.log('Capability contract checks passed: ' + checks.length + '/' + checks.length)
