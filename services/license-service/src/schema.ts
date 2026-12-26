import { sql } from 'drizzle-orm'
import {
  boolean,
  date,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'

import type { LicenseClaims } from './license.js'

export const entitlements = pgTable('entitlements', {
  userId: text('user_id').primaryKey(),
  plan: text('plan').notNull().default('free'),
  basePlan: text('base_plan').notNull().default('free'),
  active: boolean('active').notNull().default(false),
  dailyLimit: integer('daily_limit').notNull().default(0),
  usedToday: integer('used_today').notNull().default(0),
  localDailyLimit: integer('local_daily_limit').notNull().default(10),
  localUsedToday: integer('local_used_today').notNull().default(0),
  resetDate: date('reset_date').notNull().defaultNow(),
  stripeCustomerId: text('stripe_customer_id'),
  subscriptionId: text('subscription_id'),
  subscriptionStatus: text('subscription_status'),
  currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
  accessExpiresAt: timestamp('access_expires_at', { withTimezone: true }),
  extensionExpiresAt: timestamp('extension_expires_at', { withTimezone: true }),
  entitlementReconciliationRequired: boolean('entitlement_reconciliation_required').notNull().default(false),
  lastStripeSessionId: text('last_stripe_session_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const tamvLicenseDevices = pgTable(
  'tamv_license_devices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: text('user_id').notNull(),
    deviceHash: text('device_hash').notNull(),
    label: text('label').notNull().default('Navegador'),
    status: text('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [unique('tamv_license_devices_user_id_device_hash_key').on(table.userId, table.deviceHash)],
)

export const tamvLicenses = pgTable('tamv_licenses', {
  id: uuid('id').defaultRandom().primaryKey(),
  jti: text('jti').notNull().unique(),
  userId: text('user_id').notNull(),
  deviceId: uuid('device_id').notNull(),
  deviceHash: text('device_hash').notNull(),
  product: text('product').notNull().default('play-and-go'),
  edition: text('edition').notNull().default('commercial'),
  plan: text('plan').notNull(),
  status: text('status').notNull().default('active'),
  claims: jsonb('claims').$type<LicenseClaims>().notNull(),
  token: text('token').notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokeReason: text('revoke_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const tamvLicenseUsage = pgTable(
  'tamv_license_usage',
  {
    licenseId: uuid('license_id').notNull(),
    userId: text('user_id').notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    bucket: text('bucket').notNull(),
    used: integer('used').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.licenseId, table.periodStart, table.bucket] })],
)

export const tamvLicenseJobs = pgTable('tamv_license_jobs', {
  id: uuid('id').primaryKey(),
  userId: text('user_id').notNull(),
  licenseId: uuid('license_id').notNull(),
  feature: text('feature').notNull(),
  status: text('status').notNull().default('active'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true })
    .notNull()
    .default(sql`now() + interval '15 minutes'`),
  completedAt: timestamp('completed_at', { withTimezone: true }),
})

export const tamvLicenseEvents = pgTable('tamv_license_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  eventId: text('event_id').notNull().unique(),
  userId: text('user_id'),
  licenseId: uuid('license_id'),
  eventType: text('event_type').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  signature: text('signature'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})
