'use client'

import { useCallback, useState, type FormEvent, type SyntheticEvent } from 'react'
import { Download, Layers, LoaderCircle, Scissors, ShieldCheck } from 'lucide-react'

interface ArtifactView {
  id: string
  kind: string
  label: string
  format: string
  version: number
  durationSeconds: number | null
  byteSize: number | null
  operation: string | null
  createdAt: string
  downloadUrl: string
  editable: boolean
}

interface RightsView {
  provider: string
  model: string | null
  source: string
  licenseName: string
  licenseUrl: string | null
  commercialUse: 'allowed' | 'restricted' | 'unknown'
  consentRequired: boolean
  consentStatus: string
  consentNote: string | null
  notes: string | null
}

interface VersionsPayload {
  song: { id: string; title: string | null; status: string; editable: boolean }
  artifacts: ArtifactView[]
  rights: RightsView[]
  stems?: { available: boolean; label: string; model: string; missing: string[] }
}

const COMMERCIAL: Record<RightsView['commercialUse'], { label: string; tone: 'mint' | 'amber' | 'cyan' }> = {
  allowed: { label: 'Uso comercial permitido', tone: 'mint' },
  restricted: { label: 'Uso comercial restringido', tone: 'amber' },
  unknown: { label: 'Uso comercial por verificar', tone: 'cyan' },
}

const KIND_LABEL: Record<string, string> = {
  original: 'Original',
  version: 'Versión',
  stem: 'Stem',
  export: 'Exportación',
}

function formatSize(bytes: number | null): string {
  if (!bytes || !Number.isFinite(bytes)) return ''
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Versiones, edición WAV y procedencia de una canción.
 *
 * Se carga sólo al abrir el desplegable: la biblioteca con muchas canciones no
 * dispara una petición por fila. Cada edición crea una versión nueva enlazada a
 * su padre; el original nunca se sobrescribe.
 */
export function SongVersions({ songId, title }: { songId: string; title: string }) {
  const [open, setOpen] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [data, setData] = useState<VersionsPayload | null>(null)

  const [label, setLabel] = useState('')
  const [trimStart, setTrimStart] = useState('')
  const [trimEnd, setTrimEnd] = useState('')
  const [gainDb, setGainDb] = useState('')
  const [fadeIn, setFadeIn] = useState('')
  const [fadeOut, setFadeOut] = useState('')
  const [normalize, setNormalize] = useState(false)
  const [stemsBusy, setStemsBusy] = useState(false)
  const [stemsNotice, setStemsNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await fetch(`/api/songs/${songId}/artifacts`, { cache: 'no-store' })
      const body = (await response.json().catch(() => null)) as (VersionsPayload & { error?: string }) | null
      if (!response.ok || !body) throw new Error(body?.error ?? 'No se pudieron cargar las versiones.')
      setData(body)
      setLoaded(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron cargar las versiones.')
    } finally {
      setLoading(false)
    }
  }, [songId])

  function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    const isOpen = event.currentTarget.open
    setOpen(isOpen)
    if (isOpen && !loaded && !loading) void load()
  }

  function buildOperations(): Array<Record<string, unknown>> {
    const operations: Array<Record<string, unknown>> = []
    if (trimStart !== '' || trimEnd !== '') {
      const start = trimStart === '' ? 0 : Number(trimStart)
      const end = trimEnd === '' ? undefined : Number(trimEnd)
      if (!Number.isFinite(start) || start < 0) throw new Error('El inicio del recorte debe ser un número mayor o igual a 0.')
      if (end !== undefined && (!Number.isFinite(end) || end <= start)) throw new Error('El fin del recorte debe ser mayor que el inicio.')
      operations.push(end === undefined ? { type: 'trim', startSeconds: start } : { type: 'trim', startSeconds: start, endSeconds: end })
    }
    if (normalize) operations.push({ type: 'normalize', peakDb: -1 })
    if (gainDb !== '') {
      const db = Number(gainDb)
      if (!Number.isFinite(db) || db < -36 || db > 24) throw new Error('La ganancia debe estar entre -36 y 24 dB.')
      if (db !== 0) operations.push({ type: 'gain', db })
    }
    if (fadeIn !== '') {
      const seconds = Number(fadeIn)
      if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 30) throw new Error('El fundido de entrada debe estar entre 0 y 30 s.')
      operations.push({ type: 'fadeIn', seconds })
    }
    if (fadeOut !== '') {
      const seconds = Number(fadeOut)
      if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 30) throw new Error('El fundido de salida debe estar entre 0 y 30 s.')
      operations.push({ type: 'fadeOut', seconds })
    }
    if (!operations.length) throw new Error('Indica al menos un ajuste para crear la versión.')
    return operations
  }

  async function createVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError(null)
    setNotice(null)
    let operations: Array<Record<string, unknown>>
    try {
      operations = buildOperations()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Ajustes inválidos.')
      return
    }
    setBusy(true)
    try {
      const response = await fetch(`/api/songs/${songId}/artifacts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: label.trim() || undefined, operations }),
      })
      const body = (await response.json().catch(() => null)) as { artifact?: ArtifactView; error?: string } | null
      if (!response.ok || !body?.artifact) throw new Error(body?.error ?? 'No se pudo crear la versión.')
      setNotice(`Versión ${body.artifact.version} creada: ${body.artifact.label}.`)
      setLabel('')
      setTrimStart('')
      setTrimEnd('')
      setGainDb('')
      setFadeIn('')
      setFadeOut('')
      setNormalize(false)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo crear la versión.')
    } finally {
      setBusy(false)
    }
  }

  async function separateStems() {
    if (stemsBusy) return
    setStemsNotice(null)
    setError(null)
    setStemsBusy(true)
    try {
      const response = await fetch(`/api/songs/${songId}/stems`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      const body = (await response.json().catch(() => null)) as
        | { artifacts?: ArtifactView[]; reused?: boolean; error?: string }
        | null
      if (!response.ok || !body) throw new Error(body?.error ?? 'No se pudieron separar los stems.')
      const count = body.artifacts?.length ?? 0
      setStemsNotice(
        body.reused
          ? `Esta versión ya tenía ${count} stems guardados; se muestran sin volver a procesar.`
          : `${count} stems creados y guardados en tu biblioteca privada.`,
      )
      await load()
    } catch (cause) {
      setStemsNotice(cause instanceof Error ? cause.message : 'No se pudieron separar los stems.')
    } finally {
      setStemsBusy(false)
    }
  }

  const editable = Boolean(data?.song.editable)
  const stemInfo = data?.stems ?? { available: false, label: 'Separación en stems', model: 'htdemucs', missing: ['configuración del servicio'] }
  const hasWavSource = Boolean(data) && (Boolean(data?.song.editable) || Boolean(data?.artifacts.some((artifact) => artifact.format === 'wav' && artifact.kind !== 'stem')))
  const hasStems = Boolean(data?.artifacts.some((artifact) => artifact.kind === 'stem'))
  const stemsDisabled = stemsBusy || !stemInfo.available || !hasWavSource || data?.song.status !== 'ready'

  return (
    <details className="mt-4" onToggle={handleToggle}>
      <summary className="pg-minilink inline-flex cursor-pointer items-center gap-2">
        <Layers size={15} aria-hidden /> Versiones, edición y derechos{data ? ` (${data.artifacts.length})` : ''}
      </summary>

      <div className="pg-inset mt-3 p-4">
        {!open && !loaded ? null : loading && !data ? (
          <p className="pg-note">Cargando versiones…</p>
        ) : error && !data ? (
          <div>
            <p role="alert" className="pg-note" data-tone="error">{error}</p>
            <button type="button" onClick={() => void load()} className="pg-btn pg-btn-ghost pg-btn-sm mt-3">
              Reintentar
            </button>
          </div>
        ) : data ? (
          <div className="flex flex-col gap-5">
            <section aria-label="Derechos y procedencia">
              <h4 className="pg-label flex items-center gap-2" data-tone="muted">
                <ShieldCheck size={14} aria-hidden /> Procedencia de {title}
              </h4>
              {data.rights.length === 0 ? (
                <p className="pg-note mt-2">
                  Sin registro de procedencia: esta canción se guardó antes de activar el registro de derechos.
                </p>
              ) : (
                <ul className="mt-2 flex flex-col gap-2">
                  {data.rights.map((rights, index) => {
                    const commercial = COMMERCIAL[rights.commercialUse] ?? COMMERCIAL.unknown
                    return (
                      <li key={`${rights.provider}-${rights.source}-${index}`} className="text-[13px] leading-5" style={{ color: 'var(--pg-text)' }}>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="pg-pill" data-tone={commercial.tone}>{commercial.label}</span>
                          <span className="pg-pill">{rights.provider}{rights.model ? ` · ${rights.model}` : ''}</span>
                          <span className="pg-pill">
                            {rights.consentStatus === 'declared_by_user' ? 'Letra declarada por el usuario' : 'Sin consentimiento requerido'}
                          </span>
                        </div>
                        <p className="pg-note mt-1.5">
                          Licencia: {rights.licenseUrl ? (
                            <a href={rights.licenseUrl} target="_blank" rel="noreferrer noopener" className="underline">{rights.licenseName}</a>
                          ) : rights.licenseName}
                          {rights.notes ? ` — ${rights.notes}` : ''}
                        </p>
                        {rights.consentNote && <p className="pg-note mt-1">{rights.consentNote}</p>}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

            <section aria-label="Versiones de audio">
              <h4 className="pg-label flex items-center gap-2" data-tone="muted">
                <Layers size={14} aria-hidden /> Versiones guardadas
              </h4>
              {data.artifacts.length === 0 ? (
                <p className="pg-note mt-2">
                  Aún no hay versiones registradas. El original aparece en cuanto el audio quede guardado; también
                  puedes editar la canción para crear la primera versión.
                </p>
              ) : (
                <ul className="mt-2 flex flex-col gap-3">
                  {data.artifacts.map((artifact) => (
                    <li key={artifact.id} className="rounded-xl border p-3" style={{ borderColor: 'var(--pg-line)' }}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0">
                          <strong className="text-sm" style={{ color: 'var(--pg-ink)' }}>
                            v{artifact.version} · {artifact.label}
                          </strong>
                          <span className="pg-note mt-0.5 block">
                            {KIND_LABEL[artifact.kind] ?? artifact.kind}
                            {artifact.operation ? ` · ${artifact.operation}` : ''}
                            {artifact.durationSeconds != null ? ` · ${Math.round(artifact.durationSeconds)} s` : ''}
                            {artifact.byteSize ? ` · ${formatSize(artifact.byteSize)}` : ''}
                            {` · ${artifact.format.toUpperCase()}`}
                          </span>
                        </span>
                        <a href={artifact.downloadUrl} download className="pg-icon-btn" aria-label={`Descargar versión ${artifact.version}: ${artifact.label}`}>
                          <Download size={16} />
                        </a>
                      </div>
                      <audio controls preload="none" src={artifact.downloadUrl} className="mt-3 w-full" aria-label={`Reproducir versión ${artifact.version}: ${artifact.label}`}>
                        Tu navegador no soporta reproducción de audio.
                      </audio>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-label="Separar en stems">
              <h4 className="pg-label flex items-center gap-2" data-tone="muted">
                <Layers size={14} aria-hidden /> Separar en stems
              </h4>
              <p className="pg-note mt-2">
                Demucs (MIT) separa el último WAV en voces, batería, bajo y otros. Cada stem queda como artefacto privado
                y se puede escuchar, descargar o editar como cualquier versión.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void separateStems()}
                  disabled={stemsDisabled}
                  className="pg-btn pg-btn-primary pg-btn-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {stemsBusy ? <LoaderCircle size={15} className="animate-spin" aria-hidden /> : <Layers size={15} aria-hidden />}
                  {stemsBusy ? 'Separando… puede tardar' : hasStems ? 'Separar la versión actual' : 'Separar en stems (Demucs)'}
                </button>
                <p className="pg-note">
                  {!stemInfo.available
                    ? `No disponible: falta ${stemInfo.missing.join(', ') || 'configuración del servicio'}.`
                    : !hasWavSource
                      ? 'Necesita un WAV guardado en tu biblioteca.'
                      : 'El audio se procesa en el servicio privado de stems; no se envía a terceros.'}
                </p>
              </div>
              {stemsNotice && (
                <p role="status" aria-live="polite" className="pg-note mt-3" data-tone="pending">
                  {stemsNotice}
                </p>
              )}
            </section>

            <section aria-label="Editar audio">
              <h4 className="pg-label flex items-center gap-2" data-tone="muted">
                <Scissors size={14} aria-hidden /> Crear una versión WAV
              </h4>
              {editable && data.song.status === 'ready' ? (
                <form onSubmit={createVersion} className="mt-3 flex flex-col gap-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="pg-label flex flex-col gap-1.5">
                      Nombre de la versión (opcional)
                      <input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder="Ej. Versión para redes" className="pg-field h-10 text-sm" />
                    </label>
                    <label className="pg-label flex flex-col gap-1.5">
                      Ganancia (dB, -36 a 24)
                      <input value={gainDb} onChange={(event) => setGainDb(event.target.value)} inputMode="decimal" placeholder="0" className="pg-field h-10 text-sm" />
                    </label>
                    <label className="pg-label flex flex-col gap-1.5">
                      Recorte: inicio (s)
                      <input value={trimStart} onChange={(event) => setTrimStart(event.target.value)} inputMode="decimal" placeholder="0" className="pg-field h-10 text-sm" />
                    </label>
                    <label className="pg-label flex flex-col gap-1.5">
                      Recorte: fin (s)
                      <input value={trimEnd} onChange={(event) => setTrimEnd(event.target.value)} inputMode="decimal" placeholder="Final" className="pg-field h-10 text-sm" />
                    </label>
                    <label className="pg-label flex flex-col gap-1.5">
                      Fundido de entrada (s)
                      <input value={fadeIn} onChange={(event) => setFadeIn(event.target.value)} inputMode="decimal" placeholder="0" className="pg-field h-10 text-sm" />
                    </label>
                    <label className="pg-label flex flex-col gap-1.5">
                      Fundido de salida (s)
                      <input value={fadeOut} onChange={(event) => setFadeOut(event.target.value)} inputMode="decimal" placeholder="0" className="pg-field h-10 text-sm" />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--pg-text)' }}>
                    <input type="checkbox" checked={normalize} onChange={(event) => setNormalize(event.target.checked)} />
                    Normalizar el pico a -1 dBFS
                  </label>
                  <div className="flex flex-wrap items-center gap-3">
                    <button type="submit" disabled={busy} className="pg-btn pg-btn-primary pg-btn-sm">
                      {busy && <LoaderCircle size={15} className="animate-spin" aria-hidden />}
                      {busy ? 'Procesando audio…' : 'Crear versión'}
                    </button>
                    <p className="pg-note">El original no se modifica. Se procesa en el servidor y se guarda en tu almacenamiento privado.</p>
                  </div>
                </form>
              ) : (
                <p className="pg-note mt-2">
                  {data.song.status !== 'ready'
                    ? 'La edición estará disponible cuando la canción tenga audio listo.'
                    : 'Sólo se pueden editar en el servidor los WAV guardados en tu biblioteca. Los audios de proveedor en MP3 u otro formato se descargan para editar en tu DAW.'}
                </p>
              )}
              {notice && <p role="status" aria-live="polite" className="pg-note mt-3" data-tone="pending">{notice}</p>}
              {error && <p role="alert" className="pg-note mt-3" data-tone="error">{error}</p>}
            </section>
          </div>
        ) : null}
      </div>
    </details>
  )
}
