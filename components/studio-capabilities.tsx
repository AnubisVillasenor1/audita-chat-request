import { CircleCheck, CircleSlash, ShieldCheck, TriangleAlert } from 'lucide-react'

import type { CapabilityInventory, SupportLevel } from '@/lib/music/capabilities'

const SUPPORT_LABEL: Record<SupportLevel, string> = {
  yes: 'sí',
  no: 'no',
  'model-dependent': 'según modelo',
}

const COMMERCIAL_LABEL: Record<string, string> = {
  allowed: 'Uso comercial permitido',
  restricted: 'Uso comercial restringido',
  unknown: 'Uso comercial por verificar',
}

/**
 * Panel de capacidades reales del estudio.
 *
 * Se alimenta del mismo inventario que `/api/health` y que decide los controles
 * del compositor: si aquí dice «Requiere configuración», el botón que depende de
 * esa capacidad está desactivado más abajo.
 */
export function StudioCapabilities({ inventory }: { inventory: CapabilityInventory }) {
  const active = inventory.providers.find((provider) => provider.id === inventory.activeProvider) ?? inventory.providers[0]
  const engineItems = Object.entries(inventory.engines)
  const providerBlocked = !active.ready
  const durationText = active.durationSeconds.configurable
    ? `${active.durationSeconds.min ?? 5}–${active.durationSeconds.max ?? 120} s`
    : active.durationSeconds.note ?? 'La duración la decide el proveedor'

  return (
    <section className="pg-card p-5 md:p-7" aria-labelledby="studio-capabilities-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="rounded-xl border p-3" style={{ borderColor: 'var(--pg-line)' }}>
            <ShieldCheck size={20} className="pg-accent-mint" aria-hidden />
          </span>
          <div>
            <p className="pg-eyebrow">Inventario de capacidades</p>
            <h2 id="studio-capabilities-title" className="pg-block-title mt-1">
              Qué puedes hacer hoy aquí
            </h2>
            <p className="pg-note mt-2 max-w-2xl">
              Cada control del estudio corresponde a una función implementada. Lo que depende de credenciales o de un
              servicio externo se muestra desactivado con el motivo exacto.
            </p>
          </div>
        </div>
        <span className="pg-pill" data-tone={providerBlocked ? 'amber' : 'mint'}>
          Proveedor activo: {active.label}
        </span>
      </div>

      <ul className="mt-5 grid gap-3 md:grid-cols-2">
        {engineItems.map(([key, engine]) => {
          const unavailableByDesign = key === 'stemSeparation'
          return (
            <li key={key} className="pg-inset flex items-start gap-3 p-4">
              {engine.available ? (
                <CircleCheck size={17} className="pg-accent-mint mt-0.5 shrink-0" aria-hidden />
              ) : (
                <CircleSlash size={17} className="pg-accent-muted mt-0.5 shrink-0" aria-hidden />
              )}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-sm" style={{ color: 'var(--pg-ink)' }}>
                    {engine.label}
                  </strong>
                  <span className="pg-pill" data-tone={engine.available ? 'mint' : unavailableByDesign ? undefined : 'amber'}>
                    {engine.available ? 'Disponible' : unavailableByDesign ? 'No disponible' : 'Requiere configuración'}
                  </span>
                </div>
                <p className="pg-note mt-1.5">{engine.detail}</p>
                {!engine.available && engine.missing.length > 0 && (
                  <p className="pg-meta mt-2">
                    Falta: {engine.missing.map((name, index) => (
                      <span key={name}>
                        {index > 0 ? ', ' : ''}
                        <code>{name}</code>
                      </span>
                    ))}
                  </p>
                )}
              </div>
            </li>
          )
        })}
      </ul>

      <div className="pg-inset mt-4 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {providerBlocked ? (
            <TriangleAlert size={16} className="pg-accent-amber shrink-0" aria-hidden />
          ) : (
            <CircleCheck size={16} className="pg-accent-mint shrink-0" aria-hidden />
          )}
          <strong className="text-sm" style={{ color: 'var(--pg-ink)' }}>
            Estudio con voces: {active.label}
          </strong>
          <span className="pg-pill" data-tone={providerBlocked ? 'amber' : 'mint'}>
            {providerBlocked ? 'Requiere configuración' : 'Disponible'}
          </span>
        </div>
        <dl className="mt-3 grid gap-x-6 gap-y-2 text-[13px] leading-5 sm:grid-cols-2" style={{ color: 'var(--pg-text)' }}>
          <div>
            <dt className="pg-label" data-tone="muted">Modalidad</dt>
            <dd>{active.mode === 'sync' ? 'Síncrono (devuelve el audio en la respuesta)' : 'Asíncrono (resultado por callback)'}</dd>
          </div>
          <div>
            <dt className="pg-label" data-tone="muted">Voz cantada</dt>
            <dd>{SUPPORT_LABEL[active.operations.vocals]}</dd>
          </div>
          <div>
            <dt className="pg-label" data-tone="muted">Duración</dt>
            <dd>{durationText}</dd>
          </div>
          <div>
            <dt className="pg-label" data-tone="muted">Derechos</dt>
            <dd>{COMMERCIAL_LABEL[active.rights.commercialUse] ?? active.rights.commercialUse}</dd>
          </div>
        </dl>
        {providerBlocked && (
          <p className="pg-note mt-3">
            El botón «Con voces» permanece desactivado hasta configurar:{' '}
            {active.blockers.map((name, index) => (
              <span key={name}>
                {index > 0 ? ', ' : ''}
                <code>{name}</code>
              </span>
            ))}
            . El motor local sigue disponible sin costo.
          </p>
        )}
      </div>

      <details className="mt-4">
        <summary className="pg-minilink cursor-pointer">Detalle de los cinco proveedores</summary>
        <ul className="mt-3 flex flex-col gap-2">
          {inventory.providers.map((provider) => (
            <li key={provider.id} className="flex flex-wrap items-start justify-between gap-2 border-t pt-2 text-sm" style={{ borderColor: 'var(--pg-line)' }}>
              <span className="min-w-0">
                <strong style={{ color: 'var(--pg-ink)' }}>{provider.label}</strong>
                <span className="pg-note block">
                  {provider.mode === 'sync' ? 'Síncrono' : 'Asíncrono'} · voz: {SUPPORT_LABEL[provider.operations.vocals]} · {COMMERCIAL_LABEL[provider.rights.commercialUse] ?? provider.rights.commercialUse}
                  {provider.ready && ' · listo'}
                  {!provider.ready && provider.blockers.length > 0 && ` · falta: ${provider.blockers.join(', ')}`}
                </span>
              </span>
              <span className="pg-pill shrink-0" data-tone={provider.ready ? 'mint' : provider.configured ? 'amber' : undefined}>
                {provider.ready ? 'Listo' : provider.configured ? 'Configuración incompleta' : 'Sin configurar'}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  )
}
