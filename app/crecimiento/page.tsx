import { desc, eq } from 'drizzle-orm'
import Link from 'next/link'

import { AccountTabs } from '@/components/account/account-tabs'
import { CreatorGrowthWorkspace } from '@/components/creator-growth-workspace'
import { getCurrentUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { creatorProfiles, growthPlans, monetizationOpportunities } from '@/lib/db/schema'
import { serializeCreatorProfile, serializeGrowthPlan, serializeMonetizationOpportunity } from '@/lib/growth-records'

type Profile = { stage: string; primary_goal: string | null; genre: string | null; skills: string[]; available_hours_per_week: number | null; budget_level: string | null; audience_size: number }
type Plan = { id: string; horizon_days: number; focus_area: string; ai_summary: string | null; plan: { steps?: Array<{ id: string; week: number; phase: string; title: string; description: string; actions: string[] }> }; created_at: string }
type Opportunity = { id: string; title: string; description: string; category: string; difficulty: string; time_to_first_result: string | null; recommended_actions: string[] }

export default async function CreatorGrowthPage() {
  const user = await getCurrentUser()
  let initialData = { profile: null as Profile | null, plans: [] as Plan[], opportunities: [] as Opportunity[] }
  if (user) {
    try {
      const [profiles, plans, opportunities] = await Promise.all([
        db.select().from(creatorProfiles).where(eq(creatorProfiles.userId, user.id)).limit(1),
        db.select().from(growthPlans).where(eq(growthPlans.userId, user.id)).orderBy(desc(growthPlans.createdAt)).limit(5),
        db.select().from(monetizationOpportunities).where(eq(monetizationOpportunities.userId, user.id)).orderBy(desc(monetizationOpportunities.createdAt)).limit(8),
      ])
      const profile = profiles[0]
      initialData = {
        profile: profile ? (serializeCreatorProfile(profile) as Profile) : null,
        plans: plans.map((plan) => serializeGrowthPlan(plan) as unknown as Plan),
        opportunities: opportunities.map((item) => serializeMonetizationOpportunity(item) as unknown as Opportunity),
      }
    } catch (error) {
      console.error('[crecimiento] carga inicial falló', error instanceof Error ? error.message : String(error))
    }
  }
  return <main className="pg-shell min-h-screen" style={{ background: 'var(--pg-bg)' }}><div className="pg-container max-w-6xl py-10"><Link href="/" className="pg-navlink">← Volver a Play and Go</Link><header className="mb-7 mt-6"><p className="pg-eyebrow">PLAY &amp; GO · Creator Operating System</p><h1 className="pg-title">Crece con intención</h1><p className="pg-lede mt-3 max-w-3xl">Una ruta práctica para desarrollar tu proyecto musical con objetivos, tiempo y recursos reales. Tus datos permanecen asociados a tu cuenta.</p></header><div className="mb-7"><AccountTabs active="crecimiento"/></div>{user ? <CreatorGrowthWorkspace initialData={initialData}/> : <section className="pg-card p-6"><h2 className="pg-block-title">Inicia sesión para guardar tu ruta</h2><p className="pg-note mt-2">Tu perfil, plan y oportunidades se guardan de forma privada en tu cuenta.</p><Link href="/auth?mode=login" className="pg-btn pg-btn-primary mt-5 inline-flex">Iniciar sesión</Link></section>}</div></main>
}
