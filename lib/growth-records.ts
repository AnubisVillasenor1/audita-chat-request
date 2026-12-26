import type { creatorProfiles, growthPlans, monetizationOpportunities } from '@/lib/db/schema'

type CreatorProfileRow = typeof creatorProfiles.$inferSelect
type GrowthPlanRow = typeof growthPlans.$inferSelect
type MonetizationOpportunityRow = typeof monetizationOpportunities.$inferSelect

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

/** La API y la página comparten la forma en snake_case que consume la interfaz. */
export function serializeCreatorProfile(profile: CreatorProfileRow) {
  return {
    id: profile.id,
    stage: profile.stage,
    primary_goal: profile.primaryGoal,
    genre: profile.genre,
    skills: asArray<string>(profile.skills),
    available_hours_per_week: profile.availableHoursPerWeek,
    budget_level: profile.budgetLevel,
    audience_size: profile.audienceSize,
    monetization_interest: asArray<string>(profile.monetizationInterest),
    created_at: profile.createdAt.toISOString(),
    updated_at: profile.updatedAt.toISOString(),
  }
}

export function serializeGrowthPlan(plan: GrowthPlanRow) {
  return {
    id: plan.id,
    horizon_days: plan.horizonDays,
    focus_area: plan.focusArea,
    status: plan.status,
    plan: plan.plan as Record<string, unknown>,
    ai_summary: plan.aiSummary,
    created_at: plan.createdAt.toISOString(),
  }
}

export function serializeMonetizationOpportunity(item: MonetizationOpportunityRow) {
  return {
    id: item.id,
    title: item.title,
    description: item.description,
    category: item.category,
    difficulty: item.difficulty,
    time_to_first_result: item.timeToFirstResult,
    required_assets: asArray<string>(item.requiredAssets),
    recommended_actions: asArray<string>(item.recommendedActions),
    fit_score: item.fitScore,
    created_at: item.createdAt.toISOString(),
  }
}
