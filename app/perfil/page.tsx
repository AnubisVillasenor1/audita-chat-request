import type { Metadata } from 'next'

import { AccountTabs } from '@/components/account/account-tabs'
import { ProfilePanel } from '@/components/account/profile-panel'

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  title: 'Mi cuenta',
  description: 'Tu plan, tu cupo diario y tu progreso en el curso de música con IA.',
}

export default function PerfilPage() {
  return (
    <main
      className="pg-shell relative min-h-screen overflow-x-clip"
      style={{ background: 'var(--pg-bg)' }}
    >
      <div aria-hidden className="pg-glow" />

      <div className="pg-container max-w-4xl pb-20 pt-6">
        <AccountTabs active="perfil" />

        <div className="mt-6">
          <ProfilePanel />
        </div>
      </div>
    </main>
  )
}
