import Link from 'next/link'

export const dynamic = 'force-dynamic'

export default function AceMusicStudioPage() {
  const deployedServiceMissing = process.env.NODE_ENV === 'production' && !process.env.TAMV_MUSIC_API_URL

  return (
    <main className="pg-shell min-h-screen" style={{ background: 'var(--pg-bg)' }}>
      <div className="pg-container py-8" style={{ maxWidth: '76rem' }}>
        <Link href="/studio" className="pg-navlink">← Volver al estudio</Link>
        <header className="mb-6 mt-6">
          <p className="pg-eyebrow">TAMV Online Network · ACE-Step</p>
          <h1 className="pg-title">TAMV AI Music Studio</h1>
          <p className="pg-lede">MVP de generación de audio con biblioteca local. La generación real requiere conectar un servidor ACE-Step compatible.</p>
        </header>
        {deployedServiceMissing ? (
          <section className="pg-card p-6" role="status">
            <h2 className="pg-block-title">Servicio de música pendiente de configurar</h2>
            <p className="pg-note mt-3">Para habilitar este estudio en un despliegue, aloja el servicio Python incluido en <code>services/tamv-music-mvp</code> y configura <code>TAMV_MUSIC_API_URL</code> con su URL base. El motor ACE-Step se configura por separado mediante <code>ACE_API_URL</code>.</p>
          </section>
        ) : (
          <iframe
            src="/tamv-music/"
            title="TAMV AI Music Studio"
            className="w-full rounded-2xl border"
            style={{ minHeight: 'min(1000px, 82vh)', borderColor: 'var(--pg-line)' }}
          />
        )}
      </div>
    </main>
  )
}
