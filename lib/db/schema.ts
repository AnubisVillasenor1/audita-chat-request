import {
  bigint,
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  real,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'

const createdAt = (name = 'createdAt') => timestamp(name, { withTimezone: true }).notNull().defaultNow()
const updatedAt = (name = 'updatedAt') => timestamp(name, { withTimezone: true }).notNull().defaultNow()

export const authUser = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('emailVerified').notNull().default(false),
  image: text('image'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  role: text('role').notNull().default('user'),
})

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  token: text('token').notNull().unique(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  ipAddress: text('ipAddress'),
  userAgent: text('userAgent'),
  userId: text('userId').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
})

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('accountId').notNull(),
  providerId: text('providerId').notNull(),
  userId: text('userId').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
  accessToken: text('accessToken'),
  refreshToken: text('refreshToken'),
  idToken: text('idToken'),
  accessTokenExpiresAt: timestamp('accessTokenExpiresAt', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refreshTokenExpiresAt', { withTimezone: true }),
  scope: text('scope'),
  password: text('password'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const profiles = pgTable('profiles', {
  id: text('id').primaryKey(),
  displayName: text('display_name').notNull().default(''),
  role: text('role').notNull().default('user'),
  createdAt: createdAt('created_at'),
  updatedAt: updatedAt('updated_at'),
})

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
  updatedAt: updatedAt('updated_at'),
})

export const audioGenerationTasks = pgTable('audio_generation_tasks', {
  id: uuid('id').defaultRandom().primaryKey(),
  taskId: uuid('task_id').notNull().unique(),
  userId: text('user_id').notNull(),
  federationId: text('federation_id').notNull().default('FED-01'),
  idempotencyKey: uuid('idempotency_key').notNull(),
  prompt: text('prompt').notNull(),
  mode: text('mode').notNull().default('instrumental'),
  status: text('status').notNull().default('queued'),
  progress: integer('progress').notNull().default(0),
  parameters: jsonb('parameters').notNull().default({}),
  audioObjectKey: text('audio_object_key'),
  audioBucket: text('audio_bucket'),
  audioMimeType: text('audio_mime_type'),
  byteSize: bigint('byte_size', { mode: 'number' }),
  durationSeconds: numeric('duration_seconds'),
  sampleRate: integer('sample_rate'),
  contentHash: text('content_hash'),
  spectralMetadata: jsonb('spectral_metadata'),
  errorMessage: text('error_message'),
  quotaRefunded: boolean('quota_refunded').notNull().default(false),
  createdAt: createdAt('created_at'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
})

export const voiceProfiles = pgTable('voice_profiles', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  federationId: text('federation_id').notNull().default('FED-01'),
  name: text('name').notNull(),
  description: text('description'),
  language: text('language').notNull(),
  baseVoiceId: text('base_voice_id').notNull(),
  characteristics: jsonb('characteristics').notNull().default({}),
  isConsented: boolean('is_consented').notNull().default(false),
  consentVersion: text('consent_version'),
  consentedAt: timestamp('consented_at', { withTimezone: true }),
  status: text('status').notNull().default('active'),
  createdAt: createdAt('created_at'),
  updatedAt: updatedAt('updated_at'),
})

export const voiceGenerations = pgTable('voice_generations', {
  id: uuid('id').defaultRandom().primaryKey(),
  taskId: uuid('task_id').notNull().unique(),
  voiceProfileId: uuid('voice_profile_id').notNull(),
  userId: text('user_id').notNull(),
  federationId: text('federation_id').notNull().default('FED-01'),
  text: text('text').notNull(),
  language: text('language').notNull(),
  status: text('status').notNull().default('processing'),
  progress: integer('progress').notNull().default(0),
  parameters: jsonb('parameters').notNull().default({}),
  audioBucket: text('audio_bucket'),
  audioObjectKey: text('audio_object_key'),
  audioMimeType: text('audio_mime_type'),
  contentHash: text('content_hash'),
  errorMessage: text('error_message'),
  idempotencyKey: uuid('idempotency_key').notNull(),
  byteSize: bigint('byte_size', { mode: 'number' }),
  createdAt: createdAt('created_at'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
})

export const voiceConsents = pgTable('voice_consents', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  voiceProfileId: uuid('voice_profile_id').notNull(),
  consentType: text('consent_type').notNull(),
  consentText: text('consent_text').notNull(),
  consentVersion: text('consent_version').notNull(),
  acceptedAt: createdAt('accepted_at'),
})

export const generationCallbackTickets = pgTable('generation_callback_tickets', {
  nonce: text('nonce').primaryKey(),
  songId: uuid('song_id').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
})

export const songs = pgTable('songs', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  title: text('title').notNull(),
  prompt: text('prompt').notNull(),
  genre: text('genre'),
  tempo: integer('tempo'),
  vocalStyle: text('vocal_style'),
  instrumentation: text('instrumentation'),
  lyrics: text('lyrics'),
  engine: text('engine').notNull().default('local'),
  status: text('status').notNull().default('queued'),
  audioUrl: text('audio_url'),
  storagePath: text('storage_path'),
  durationSeconds: numeric('duration_seconds', { precision: 7, scale: 2 }),
  providerTaskId: text('provider_task_id'),
  error: text('error'),
  quotaRefundedAt: timestamp('quota_refunded_at', { withTimezone: true }),
  lessonId: text('lesson_id'),
  musicalKey: text('musical_key'),
  analysis: jsonb('analysis').notNull().default({}),
  coreVersion: text('core_version').notNull().default('2.0.0'),
  analyzedAt: timestamp('analyzed_at', { withTimezone: true }),
  createdAt: createdAt('created_at'),
  updatedAt: updatedAt('updated_at'),
})

export const musicTasks = pgTable('music_tasks', {
  id: uuid('id').defaultRandom().primaryKey(),
  taskId: text('task_id').notNull().unique(),
  songId: uuid('song_id').references(() => songs.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  provider: text('provider').notNull(),
  model: text('model'),
  status: text('status').notNull().default('queued'),
  request: jsonb('request').notNull().default({}),
  attempts: integer('attempts').notNull().default(1),
  maxAttempts: integer('max_attempts').notNull().default(3),
  error: text('error'),
  audioUrl: text('audio_url'),
  storagePath: text('storage_path'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: createdAt('created_at'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const audioArtifacts = pgTable('audio_artifacts', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  songId: uuid('song_id').notNull().references(() => songs.id, { onDelete: 'cascade' }),
  parentArtifactId: uuid('parent_artifact_id'),
  kind: text('kind').notNull().default('version'),
  label: text('label').notNull().default('Versión'),
  format: text('format').notNull().default('wav'),
  mimeType: text('mime_type').notNull().default('audio/wav'),
  storagePath: text('storage_path').notNull(),
  byteSize: bigint('byte_size', { mode: 'number' }),
  durationSeconds: numeric('duration_seconds'),
  sampleRate: integer('sample_rate'),
  channels: integer('channels'),
  contentHash: text('content_hash'),
  operation: text('operation'),
  parameters: jsonb('parameters').notNull().default({}),
  metadata: jsonb('metadata').notNull().default({}),
  version: integer('version').notNull().default(1),
  createdAt: createdAt('created_at'),
})

export const rightsRecords = pgTable('rights_records', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  songId: uuid('song_id').notNull().references(() => songs.id, { onDelete: 'cascade' }),
  artifactId: uuid('artifact_id').references(() => audioArtifacts.id, { onDelete: 'set null' }),
  provider: text('provider').notNull(),
  model: text('model'),
  source: text('source').notNull(),
  licenseName: text('license_name').notNull(),
  licenseUrl: text('license_url'),
  commercialUse: text('commercial_use').notNull().default('unknown'),
  consentRequired: boolean('consent_required').notNull().default(false),
  consentStatus: text('consent_status').notNull().default('not_required'),
  consentNote: text('consent_note'),
  termsSnapshot: jsonb('terms_snapshot').notNull().default({}),
  notes: text('notes'),
  createdAt: createdAt('created_at'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const examAttempts = pgTable('exam_attempts', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  score: integer('score').notNull(),
  passed: boolean('passed').notNull(),
  answers: jsonb('answers').notNull().default({}),
  createdAt: createdAt('created_at'),
})

export const certificates = pgTable('certificates', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  code: text('code').notNull().unique(),
  examAttemptId: uuid('exam_attempt_id').references(() => examAttempts.id, { onDelete: 'set null' }),
  issuedAt: createdAt('issued_at'),
})

export const creatorProfiles = pgTable('creator_profiles', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull().unique(),
  federationId: text('federation_id').notNull().default('FED-01'),
  stage: text('stage').notNull().default('explorer'),
  primaryGoal: text('primary_goal'),
  genre: text('genre'),
  skills: jsonb('skills').notNull().default([]),
  availableHoursPerWeek: integer('available_hours_per_week'),
  budgetLevel: text('budget_level'),
  audienceSize: integer('audience_size').notNull().default(0),
  monetizationInterest: jsonb('monetization_interest').notNull().default([]),
  onboardingGoal: text('onboarding_goal'),
  experienceLevel: text('experience_level'),
  createdAt: createdAt('created_at'),
  updatedAt: updatedAt('updated_at'),
})

export const growthPlans = pgTable('growth_plans', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  creatorProfileId: uuid('creator_profile_id').notNull().references(() => creatorProfiles.id, { onDelete: 'cascade' }),
  horizonDays: integer('horizon_days').notNull(),
  focusArea: text('focus_area').notNull(),
  status: text('status').notNull().default('active'),
  plan: jsonb('plan').notNull(),
  aiSummary: text('ai_summary'),
  createdAt: createdAt('created_at'),
  updatedAt: updatedAt('updated_at'),
})

export const monetizationOpportunities = pgTable('monetization_opportunities', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  creatorProfileId: uuid('creator_profile_id').notNull().references(() => creatorProfiles.id, { onDelete: 'cascade' }),
  category: text('category').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  difficulty: text('difficulty').notNull(),
  timeToFirstResult: text('time_to_first_result'),
  requiredAssets: jsonb('required_assets').notNull().default([]),
  recommendedActions: jsonb('recommended_actions').notNull().default([]),
  fitScore: real('fit_score').notNull().default(0),
  status: text('status').notNull().default('suggested'),
  createdAt: createdAt('created_at'),
})
