import { createHash, randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { z } from 'zod'

import { config } from './config.js'
import { pool } from './db.js'
import { issueLicense } from './license.js'
import {
  LICENSE_FEATURES,
  authorizeFeature,
  findActiveLicense,
  findEntitlement,
  isUniqueViolation,
  listLicenses,
  persistLicense,
  recordLicenseEvent,
  registerDevice,
  resolvePlan,
  revokeLicense,
} from './store.js'

const app = Fastify({ logger: true, bodyLimit: 16_384 })
const userIdSchema = z.string().trim().min(1).max(191)
const issueSchema = z.object({
  userId: userIdSchema,
  deviceId: z.string().min(8).max(128),
  deviceLabel: z.string().trim().min(1).max(80).optional(),
}).strict()
const revokeSchema = z.object({ userId: userIdSchema, licenseId: z.string().min(8).max(96) }).strict()
const authorizeSchema = z.object({
  userId: userIdSchema,
  deviceId: z.string().min(8).max(128),
  feature: z.enum(LICENSE_FEATURES),
  consume: z.boolean().default(false),
  jobId: z.string().uuid().optional(),
}).strict()

app.addHook('onClose', async () => {
  await pool.end()
})

app.addHook('onRequest', async (request, reply) => {
  if (request.url === '/health') return
  const token = request.headers['x-internal-token']
  if (typeof token !== 'string' || token.length !== config.internalToken.length || !safeEqual(token, config.internalToken)) {
    return reply.code(401).send({ error: 'unauthorized' })
  }
})

app.get('/health', async () => ({ status: 'ok' }))

app.post('/v1/licenses/issue', async (request, reply) => {
  const parsed = issueSchema.safeParse(request.body)
  if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' })
  const { userId, deviceId, deviceLabel } = parsed.data
  const deviceHash = createHash('sha256').update(deviceId).digest('hex')

  const entitlementResult = await findEntitlement(userId)
    .then((data) => ({ ok: true as const, data }))
    .catch((error: unknown) => ({ ok: false as const, error }))
  if (!entitlementResult.ok) {
    request.log.error({ message: errorMessage(entitlementResult.error) }, 'entitlement lookup failed')
    return reply.code(503).send({ error: 'entitlement_unavailable' })
  }
  const plan = resolvePlan(entitlementResult.data, new Date())
  if (!plan) return reply.code(403).send({ error: 'active_entitlement_required' })

  const registrationResult = await registerDevice({ userId, deviceHash, label: deviceLabel, maxDevices: 3 })
    .then((data) => ({ ok: true as const, data }))
    .catch((error: unknown) => ({ ok: false as const, error }))
  if (!registrationResult.ok) {
    request.log.error({ message: errorMessage(registrationResult.error) }, 'device registration failed')
    return reply.code(503).send({ error: 'device_registration_failed' })
  }
  const registration = registrationResult.data
  if (!registration.deviceId || registration.status === 'device_limit') return reply.code(409).send({ error: 'device_limit_reached', activeDevices: registration.activeCount })
  if (registration.status === 'revoked') return reply.code(403).send({ error: 'device_revoked' })
  if (!['existing', 'registered'].includes(registration.status)) return reply.code(400).send({ error: 'invalid_device' })

  const existingResult = await findActiveLicense(userId, registration.deviceId, new Date())
    .then((data) => ({ ok: true as const, data }))
    .catch((error: unknown) => ({ ok: false as const, error }))
  if (!existingResult.ok) {
    request.log.error({ message: errorMessage(existingResult.error), userId }, 'license lookup failed')
    return reply.code(503).send({ error: 'license_lookup_failed' })
  }
  if (existingResult.data) return { license: existingResult.data.token, licenseId: existingResult.data.jti, reused: true }

  const issued = await issueLicense({ userId, federationId: userId, plan, deviceId: deviceHash })
  const licenseRowId = randomUUID()
  try {
    await persistLicense({
      id: licenseRowId,
      jti: issued.claims.jti,
      userId,
      deviceId: registration.deviceId,
      deviceHash,
      plan,
      claims: issued.claims,
      token: issued.license,
      issuedAt: new Date(issued.claims.iat * 1000),
      expiresAt: new Date(issued.claims.exp * 1000),
    })
  } catch (error) {
    const duplicate = isUniqueViolation(error)
    request.log.error({ message: errorMessage(error), userId }, 'license persistence failed')
    return reply.code(duplicate ? 409 : 503).send({ error: duplicate ? 'active_license_exists' : 'license_persistence_failed' })
  }
  await audit(userId, licenseRowId, 'license.issued', { plan, deviceHash, keyId: issued.keyId, keyVersion: issued.keyVersion })
  return reply.code(201).send({ license: issued.license, licenseId: issued.claims.jti, keyId: issued.keyId, keyVersion: issued.keyVersion, expiresAt: new Date(issued.claims.exp * 1000).toISOString(), features: issued.claims.features, limits: issued.claims.limits })
})

app.get('/v1/licenses/:userId', async (request, reply) => {
  const params = z.object({ userId: userIdSchema }).safeParse(request.params)
  if (!params.success) return reply.code(400).send({ error: 'invalid_request' })
  const result = await listLicenses(params.data.userId)
    .then((data) => ({ ok: true as const, data }))
    .catch((error: unknown) => ({ ok: false as const, error }))
  if (!result.ok) {
    request.log.error({ message: errorMessage(result.error) }, 'license listing failed')
    return reply.code(503).send({ error: 'licenses_unavailable' })
  }
  return { licenses: result.data }
})

app.post('/v1/licenses/revoke', async (request, reply) => {
  const parsed = revokeSchema.safeParse(request.body)
  if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' })
  const { userId, licenseId } = parsed.data
  const result = await revokeLicense(userId, licenseId)
    .then((data) => ({ ok: true as const, data }))
    .catch((error: unknown) => ({ ok: false as const, error }))
  if (!result.ok) {
    request.log.error({ message: errorMessage(result.error) }, 'license revocation failed')
    return reply.code(503).send({ error: 'revocation_failed' })
  }
  if (!result.data) return reply.code(404).send({ error: 'license_not_found_or_inactive' })
  await audit(userId, result.data.id, 'license.revoked', { reason: 'user_requested' })
  return { revoked: true, licenseId: result.data.jti }
})

app.post('/v1/features/authorize', async (request, reply) => {
  const parsed = authorizeSchema.safeParse(request.body)
  if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' })
  const { userId, deviceId, feature, consume, jobId } = parsed.data
  const deviceHash = createHash('sha256').update(deviceId).digest('hex')
  const result = await authorizeFeature({ userId, deviceHash, feature, consume, jobId })
    .then((data) => ({ ok: true as const, data }))
    .catch((error: unknown) => ({ ok: false as const, error }))
  if (!result.ok) {
    request.log.error({ message: errorMessage(result.error) }, 'feature authorization failed')
    return reply.code(503).send({ error: 'authorization_unavailable' })
  }
  const authorization = result.data
  if (!authorization.allowed) return reply.code(403).send({ error: authorization.reason || 'feature_denied' })
  return {
    allowed: true,
    reason: authorization.reason,
    plan: authorization.plan,
    limit: authorization.limitTotal,
    used: authorization.limitUsed,
    expiresAt: authorization.expiresAt,
    limits: authorization.limits,
  }
})

async function audit(userId: string, licenseId: string, eventType: string, payload: Record<string, unknown>) {
  try {
    await recordLicenseEvent(userId, licenseId, eventType, payload)
  } catch (error) {
    app.log.error({ message: errorMessage(error), eventType, userId }, 'audit event insert failed')
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function safeEqual(left: string, right: string) {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length) return false
  let diff = 0
  for (let index = 0; index < a.length; index += 1) diff |= a[index]! ^ b[index]!
  return diff === 0
}

const shutdown = () => {
  void app.close().then(() => process.exit(0))
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)

await app.listen({ port: config.port, host: '0.0.0.0' })
