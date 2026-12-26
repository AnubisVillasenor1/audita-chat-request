import { randomUUID } from 'node:crypto'
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm'

import { db } from './db.js'
import type { LicenseClaims, TamvPlan } from './license.js'
import {
  entitlements,
  tamvLicenseDevices,
  tamvLicenseEvents,
  tamvLicenseJobs,
  tamvLicenses,
  tamvLicenseUsage,
} from './schema.js'

export const LICENSE_FEATURES = [
  'studio.basic',
  'audiocore.basic',
  'audiocore.advanced',
  'voice_identity',
  'creator_growth.basic',
  'creator_growth',
  'monetization_advisor',
  'tamv_research',
] as const

export type LicenseFeature = (typeof LICENSE_FEATURES)[number]

type LicenseRow = typeof tamvLicenses.$inferSelect

export type EntitlementSnapshot = Pick<
  typeof entitlements.$inferSelect,
  | 'plan'
  | 'active'
  | 'basePlan'
  | 'extensionExpiresAt'
  | 'subscriptionId'
  | 'subscriptionStatus'
  | 'currentPeriodEnd'
  | 'entitlementReconciliationRequired'
>

export type DeviceRegistrationStatus = 'registered' | 'existing' | 'device_limit' | 'revoked'

export interface DeviceRegistrationResult {
  deviceId: string | null
  status: DeviceRegistrationStatus
  activeCount: number
}

export interface FeatureAuthorization {
  allowed: boolean
  reason: string
  licenseId: string | null
  plan: string | null
  limitTotal: number
  limitUsed: number
  expiresAt: Date | null
  limits: Record<string, number>
}

const entitlementSelection = {
  plan: entitlements.plan,
  active: entitlements.active,
  basePlan: entitlements.basePlan,
  extensionExpiresAt: entitlements.extensionExpiresAt,
  subscriptionId: entitlements.subscriptionId,
  subscriptionStatus: entitlements.subscriptionStatus,
  currentPeriodEnd: entitlements.currentPeriodEnd,
  entitlementReconciliationRequired: entitlements.entitlementReconciliationRequired,
}

const PLAN_RANK: Record<string, number> = { starter: 0, core: 1, pro: 2 }

export function resolvePlan(entitlement: EntitlementSnapshot | undefined, now: Date): TamvPlan | null {
  if (!entitlement) return null
  const reconciled = !entitlement.entitlementReconciliationRequired
  const subscriptionActive =
    reconciled &&
    Boolean(entitlement.subscriptionId) &&
    ['active', 'trialing', 'past_due'].includes(entitlement.subscriptionStatus ?? '') &&
    (!entitlement.currentPeriodEnd || entitlement.currentPeriodEnd.getTime() > now.getTime())
  if (subscriptionActive) return 'pro'
  const coreActive =
    reconciled &&
    (entitlement.basePlan === 'enrolled' ||
      (entitlement.extensionExpiresAt ? entitlement.extensionExpiresAt.getTime() > now.getTime() : false))
  return coreActive ? 'core' : null
}

export function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if ((error as { code?: unknown }).code === '23505') return true
  return isUniqueViolation((error as { cause?: unknown }).cause)
}

export async function findEntitlement(userId: string) {
  const [row] = await db
    .select(entitlementSelection)
    .from(entitlements)
    .where(eq(entitlements.userId, userId))
    .limit(1)
  return row
}

export async function registerDevice(input: {
  userId: string
  deviceHash: string
  label?: string
  maxDevices: number
}): Promise<DeviceRegistrationResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.userId}::text, 1))`)

    const [existing] = await tx
      .select()
      .from(tamvLicenseDevices)
      .where(and(eq(tamvLicenseDevices.userId, input.userId), eq(tamvLicenseDevices.deviceHash, input.deviceHash)))
      .limit(1)
      .for('update')

    const countActive = async () => {
      const [row] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(tamvLicenseDevices)
        .where(and(eq(tamvLicenseDevices.userId, input.userId), eq(tamvLicenseDevices.status, 'active')))
      return row?.count ?? 0
    }

    if (existing?.status === 'revoked') {
      return { deviceId: existing.id, status: 'revoked', activeCount: await countActive() }
    }

    const trimmedLabel = input.label?.trim()

    if (existing) {
      await tx
        .update(tamvLicenseDevices)
        .set({ lastSeenAt: new Date(), ...(trimmedLabel ? { label: trimmedLabel } : {}) })
        .where(eq(tamvLicenseDevices.id, existing.id))
      return { deviceId: existing.id, status: 'existing', activeCount: await countActive() }
    }

    const activeCount = await countActive()
    const limit = Math.min(Math.max(Math.trunc(input.maxDevices), 1), 10)
    if (activeCount >= limit) return { deviceId: null, status: 'device_limit', activeCount }

    const [inserted] = await tx
      .insert(tamvLicenseDevices)
      .values({ userId: input.userId, deviceHash: input.deviceHash, label: trimmedLabel || 'Navegador' })
      .returning({ id: tamvLicenseDevices.id })
    if (!inserted) throw new Error('device registration did not return an identifier')
    return { deviceId: inserted.id, status: 'registered', activeCount: activeCount + 1 }
  })
}

export async function findActiveLicense(userId: string, deviceId: string, now: Date) {
  const [row] = await db
    .select({ jti: tamvLicenses.jti, token: tamvLicenses.token })
    .from(tamvLicenses)
    .where(
      and(
        eq(tamvLicenses.userId, userId),
        eq(tamvLicenses.deviceId, deviceId),
        eq(tamvLicenses.status, 'active'),
        gt(tamvLicenses.expiresAt, now),
      ),
    )
    .orderBy(desc(tamvLicenses.issuedAt))
    .limit(1)
  return row
}

export async function persistLicense(input: {
  id: string
  jti: string
  userId: string
  deviceId: string
  deviceHash: string
  plan: TamvPlan
  claims: LicenseClaims
  token: string
  issuedAt: Date
  expiresAt: Date
}) {
  await db.insert(tamvLicenses).values({
    id: input.id,
    jti: input.jti,
    userId: input.userId,
    deviceId: input.deviceId,
    deviceHash: input.deviceHash,
    plan: input.plan,
    claims: input.claims,
    token: input.token,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
  })
}

export async function listLicenses(userId: string) {
  return db
    .select({
      jti: tamvLicenses.jti,
      plan: tamvLicenses.plan,
      status: tamvLicenses.status,
      issued_at: tamvLicenses.issuedAt,
      expires_at: tamvLicenses.expiresAt,
      revoked_at: tamvLicenses.revokedAt,
      device_id: tamvLicenses.deviceId,
      token: tamvLicenses.token,
    })
    .from(tamvLicenses)
    .where(eq(tamvLicenses.userId, userId))
    .orderBy(desc(tamvLicenses.issuedAt))
    .limit(30)
}

export async function revokeLicense(userId: string, licenseId: string) {
  const now = new Date()
  const [row] = await db
    .update(tamvLicenses)
    .set({ status: 'revoked', revokedAt: now, revokeReason: 'user_requested', updatedAt: now })
    .where(
      and(eq(tamvLicenses.userId, userId), eq(tamvLicenses.jti, licenseId), eq(tamvLicenses.status, 'active')),
    )
    .returning({ id: tamvLicenses.id, jti: tamvLicenses.jti })
  return row
}

export async function recordLicenseEvent(
  userId: string,
  licenseId: string,
  eventType: string,
  payload: Record<string, unknown>,
) {
  await db.insert(tamvLicenseEvents).values({
    eventId: randomUUID(),
    userId,
    licenseId,
    eventType,
    payload,
  })
}

function denied(
  reason: string,
  license?: LicenseRow,
  options: { limitTotal?: number; limitUsed?: number; limits?: Record<string, number> } = {},
): FeatureAuthorization {
  return {
    allowed: false,
    reason,
    licenseId: license?.id ?? null,
    plan: license?.plan ?? null,
    limitTotal: options.limitTotal ?? 0,
    limitUsed: options.limitUsed ?? 0,
    expiresAt: license?.expiresAt ?? null,
    limits: options.limits ?? {},
  }
}

function readClaimLimits(claims: unknown): Record<string, number> {
  if (!claims || typeof claims !== 'object') return {}
  const raw = (claims as { limits?: unknown }).limits
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const limits: Record<string, number> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value)) limits[key] = value
  }
  return limits
}

function readClaimLimit(raw: unknown, maxDigits: number, fallback: number) {
  const text =
    typeof raw === 'number' && Number.isInteger(raw) && raw >= 0
      ? String(raw)
      : typeof raw === 'string'
        ? raw
        : ''
  return text.length >= 1 && text.length <= maxDigits && /^[0-9]+$/.test(text) ? Number(text) : fallback
}

function claimIncludesFeature(claims: unknown, feature: LicenseFeature) {
  if (!claims || typeof claims !== 'object') return false
  const features = (claims as { features?: unknown }).features
  return Array.isArray(features) && features.includes(feature)
}

function utcPeriodStart(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10)
}

export async function authorizeFeature(input: {
  userId: string
  deviceHash: string
  feature: LicenseFeature
  consume: boolean
  jobId?: string
}): Promise<FeatureAuthorization> {
  return db.transaction(async (tx) => {
    const now = new Date()
    if (!input.userId || !/^[0-9a-f]{64}$/.test(input.deviceHash) || !LICENSE_FEATURES.includes(input.feature)) {
      return denied('invalid_request')
    }

    const [row] = await tx
      .select({ license: tamvLicenses })
      .from(tamvLicenses)
      .innerJoin(
        tamvLicenseDevices,
        and(eq(tamvLicenseDevices.id, tamvLicenses.deviceId), eq(tamvLicenseDevices.userId, tamvLicenses.userId)),
      )
      .where(
        and(
          eq(tamvLicenses.userId, input.userId),
          eq(tamvLicenses.deviceHash, input.deviceHash),
          eq(tamvLicenses.status, 'active'),
          isNull(tamvLicenses.revokedAt),
          gt(tamvLicenses.expiresAt, now),
          eq(tamvLicenseDevices.status, 'active'),
        ),
      )
      .orderBy(desc(tamvLicenses.issuedAt))
      .limit(1)
      .for('update')

    const license = row?.license
    if (!license) return denied('license_missing_or_expired')

    const [entitlement] = await tx
      .select(entitlementSelection)
      .from(entitlements)
      .where(eq(entitlements.userId, input.userId))
      .limit(1)

    const currentPlan = resolvePlan(entitlement, now) ?? 'starter'
    const currentRank = PLAN_RANK[currentPlan] ?? 0
    const licenseRank = PLAN_RANK[license.plan] ?? 0
    const claims = license.claims as unknown as Record<string, unknown> | null
    const limits = readClaimLimits(claims)
    const rawLimits = (claims?.limits ?? {}) as Record<string, unknown>

    if (licenseRank > currentRank) {
      return denied('entitlement_inactive_or_downgraded', license, { limits })
    }
    if (!claimIncludesFeature(claims, input.feature)) {
      return denied('feature_not_licensed', license, { limits })
    }

    const monthlyLimit = readClaimLimit(rawLimits.monthlyGenerations, 7, 0)
    const voiceLimit = readClaimLimit(rawLimits.maxVoiceGenerations, 7, 0)
    const maxJobs = Math.min(Math.max(readClaimLimit(rawLimits.maxConcurrentJobs, 3, 1), 1), 20)
    const baseLimit = input.feature === 'voice_identity' ? voiceLimit : monthlyLimit
    const buckets: Array<'monthly' | 'voice'> = input.feature === 'voice_identity' ? ['monthly', 'voice'] : ['monthly']
    const periodStart = utcPeriodStart(now)
    let monthlyUsed = 0
    let voiceUsed = 0

    if (input.consume) {
      if (input.jobId) {
        const [job] = await tx
          .select()
          .from(tamvLicenseJobs)
          .where(and(eq(tamvLicenseJobs.id, input.jobId), eq(tamvLicenseJobs.userId, input.userId)))
          .limit(1)
          .for('update')

        if (job) {
          if (job.licenseId === license.id && job.status === 'active' && job.expiresAt.getTime() > now.getTime()) {
            return {
              allowed: true,
              reason: 'duplicate_reservation',
              licenseId: license.id,
              plan: license.plan,
              limitTotal: baseLimit,
              limitUsed: 0,
              expiresAt: license.expiresAt,
              limits,
            }
          }
          return denied('job_id_already_used', license, { limitTotal: baseLimit, limits })
        }

        const [activeJobs] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(tamvLicenseJobs)
          .where(
            and(
              eq(tamvLicenseJobs.userId, input.userId),
              eq(tamvLicenseJobs.status, 'active'),
              gt(tamvLicenseJobs.expiresAt, now),
            ),
          )
        const activeCount = activeJobs?.count ?? 0
        if (activeCount >= maxJobs) {
          return denied('concurrency_limit', license, { limitTotal: maxJobs, limitUsed: activeCount, limits })
        }
      }

      for (const bucket of buckets) {
        const limit = bucket === 'voice' ? voiceLimit : monthlyLimit
        if (limit <= 0) return denied('quota_not_configured', license, { limits })

        await tx
          .insert(tamvLicenseUsage)
          .values({ licenseId: license.id, userId: input.userId, periodStart, bucket, used: 0 })
          .onConflictDoNothing()

        const [usage] = await tx
          .select({ used: tamvLicenseUsage.used })
          .from(tamvLicenseUsage)
          .where(
            and(
              eq(tamvLicenseUsage.licenseId, license.id),
              eq(tamvLicenseUsage.periodStart, periodStart),
              eq(tamvLicenseUsage.bucket, bucket),
            ),
          )
          .limit(1)
          .for('update')

        const used = usage?.used ?? 0
        if (bucket === 'voice') voiceUsed = used
        else monthlyUsed = used
        if (used >= limit) {
          return denied('monthly_quota_exhausted', license, { limitTotal: limit, limitUsed: used, limits })
        }
      }

      for (const bucket of buckets) {
        const [updated] = await tx
          .update(tamvLicenseUsage)
          .set({ used: sql`${tamvLicenseUsage.used} + 1`, updatedAt: new Date() })
          .where(
            and(
              eq(tamvLicenseUsage.licenseId, license.id),
              eq(tamvLicenseUsage.periodStart, periodStart),
              eq(tamvLicenseUsage.bucket, bucket),
            ),
          )
          .returning({ used: tamvLicenseUsage.used })
        const used = updated?.used ?? 0
        if (bucket === 'voice') voiceUsed = used
        else monthlyUsed = used
      }

      if (input.jobId) {
        await tx.insert(tamvLicenseJobs).values({
          id: input.jobId,
          userId: input.userId,
          licenseId: license.id,
          feature: input.feature,
        })
      }
    } else {
      const usages = await tx
        .select({ bucket: tamvLicenseUsage.bucket, used: tamvLicenseUsage.used })
        .from(tamvLicenseUsage)
        .where(and(eq(tamvLicenseUsage.licenseId, license.id), eq(tamvLicenseUsage.periodStart, periodStart)))
      for (const usage of usages) {
        if (usage.bucket === 'monthly') monthlyUsed = usage.used
        else if (usage.bucket === 'voice') voiceUsed = usage.used
      }
    }

    return {
      allowed: true,
      reason: 'ok',
      licenseId: license.id,
      plan: license.plan,
      limitTotal: input.feature === 'voice_identity' ? voiceLimit : monthlyLimit,
      limitUsed: input.feature === 'voice_identity' ? voiceUsed : monthlyUsed,
      expiresAt: license.expiresAt,
      limits,
    }
  })
}
