import type { Pool, PoolClient } from 'pg'

import type { Product } from '@/lib/products'

export interface DeliveryResult {
  status: 'granted' | 'queued' | 'error'
  userId?: string
  detail?: string
}

export interface SubscriptionSnapshot {
  id: string
  status: string
  currentPeriodEnd: number | null
}

const PRO_ACTIVE_STATUSES = new Set(['active', 'trialing', 'past_due'])

function isFutureDate(value: string | null | undefined, now = Date.now()): boolean {
  if (!value) return false
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) && timestamp > now
}

function periodEndIso(seconds: number | null | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null
  return new Date(seconds * 1000).toISOString()
}

export async function resolveUserId(
  admin: Pool,
  hints: { clientReferenceId?: string | null; email?: string | null },
): Promise<string | null> {
  const { clientReferenceId, email } = hints
  if (clientReferenceId) {
    const { rows } = await admin.query<{ id: string }>('SELECT id FROM public."user" WHERE id = $1 LIMIT 1', [clientReferenceId])
    if (rows[0]?.id) return rows[0].id
  }
  if (!email) return null
  const { rows } = await admin.query<{ id: string }>(
    'SELECT id FROM public."user" WHERE lower(email) = lower($1) LIMIT 1',
    [email.trim()],
  )
  return rows[0]?.id ?? null
}

export async function syncEntitlementEffectiveState(client: Pool | PoolClient, userId: string) {
  const { rows } = await client.query<{
    base_plan: string
    subscription_id: string | null
    subscription_status: string | null
    current_period_end: Date | null
    extension_expires_at: Date | null
    plan: string
  }>(
    `SELECT base_plan, subscription_id, subscription_status, current_period_end, extension_expires_at, plan
       FROM entitlements WHERE user_id = $1 FOR UPDATE`,
    [userId],
  )
  const row = rows[0]
  if (!row) return
  const now = Date.now()
  const proActive = Boolean(
    row.subscription_id && PRO_ACTIVE_STATUSES.has(row.subscription_status ?? '') &&
    (!row.current_period_end || row.current_period_end.getTime() > now),
  )
  const courseActive = row.base_plan === 'enrolled'
  const extensionActive = Boolean(row.extension_expires_at && row.extension_expires_at.getTime() > now)
  const plan = proActive ? 'pro' : courseActive ? 'enrolled' : extensionActive ? 'extension' : 'free'
  const dailyLimit = proActive ? 20 : courseActive && extensionActive ? 10 : courseActive ? 2 : extensionActive ? 10 : 0
  const localDailyLimit = proActive ? 100 : courseActive && extensionActive ? 40 : courseActive ? 20 : extensionActive ? 40 : 10
  await client.query(
    `UPDATE entitlements SET plan = $2, active = $3, daily_limit = $4,
       local_daily_limit = $5, access_expires_at = $6, updated_at = now()
     WHERE user_id = $1`,
    [userId, plan, proActive || courseActive || extensionActive, dailyLimit, localDailyLimit, plan === 'extension' ? row.extension_expires_at : null],
  )
}

export async function grantProduct(
  admin: Pool,
  userId: string,
  product: Product,
  sessionId: string,
  customerId?: string | null,
  subscription?: SubscriptionSnapshot | null,
): Promise<DeliveryResult> {
  let extensionDays: number | null = null
  if (product.id === 'play-and-go-extension') {
    const days = product.grant.accessDays
    if (days === null || days <= 0) return { status: 'error', detail: 'La extensión debe tener una duración temporal válida.' }
    extensionDays = days
  } else if (product.id === 'play-and-go-pro') {
    const periodEnd = periodEndIso(subscription?.currentPeriodEnd)
    if (!subscription || !PRO_ACTIVE_STATUSES.has(subscription.status) || !periodEnd || !isFutureDate(periodEnd)) {
      return { status: 'error', detail: 'No existe un snapshot activo y verificado de la suscripción.' }
    }
  } else if (product.id !== 'play-and-go-course') {
    return { status: 'error', detail: 'El producto no tiene una regla de entrega reconocida.' }
  }

  const client = await admin.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`entitlement:${userId}`])
    await client.query('INSERT INTO entitlements (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId])
    const grant = await client.query(
      `INSERT INTO stripe_session_grants (stripe_session_id, user_id, product_id)
       VALUES ($1, $2, $3) ON CONFLICT (stripe_session_id) DO NOTHING RETURNING stripe_session_id`,
      [sessionId, userId, product.id],
    )
    if (!grant.rowCount) {
      await client.query('COMMIT')
      return { status: 'granted', userId, detail: 'duplicate_session' }
    }

    if (product.id === 'play-and-go-course') {
      await client.query('UPDATE entitlements SET base_plan = \'enrolled\' WHERE user_id = $1', [userId])
    } else if (product.id === 'play-and-go-extension') {
      await client.query(
        `UPDATE entitlements SET extension_expires_at =
           greatest(coalesce(extension_expires_at, now()), now()) + make_interval(days => $2)
         WHERE user_id = $1`,
        [userId, extensionDays],
      )
    } else {
      await client.query(
        `UPDATE entitlements SET subscription_id = $2, subscription_status = $3,
           current_period_end = $4, entitlement_reconciliation_required = false
         WHERE user_id = $1`,
        [userId, subscription?.id, subscription?.status, periodEndIso(subscription?.currentPeriodEnd)],
      )
    }
    await client.query(
      `UPDATE entitlements SET stripe_customer_id = coalesce($2, stripe_customer_id),
         last_stripe_session_id = $3 WHERE user_id = $1`,
      [userId, customerId ?? null, sessionId],
    )
    await syncEntitlementEffectiveState(client, userId)
    await client.query('COMMIT')
    return { status: 'granted', userId }
  } catch (error) {
    await client.query('ROLLBACK')
    console.error('[fulfilment] la concesión transaccional falló', error instanceof Error ? error.message : String(error))
    return { status: 'error', detail: 'No se pudo aplicar el acceso.' }
  } finally {
    client.release()
  }
}

export async function queuePendingPayment(
  admin: Pool,
  input: {
    sessionId: string
    email: string
    productId: string
    stripeCustomerId?: string | null
    subscription?: SubscriptionSnapshot | null
  },
): Promise<DeliveryResult> {
  if (input.productId === 'play-and-go-pro' && !input.subscription?.id) {
    return { status: 'error', detail: 'No se puede encolar una suscripción sin su identificador de Stripe.' }
  }
  try {
    await admin.query(
      `INSERT INTO pending_fulfilments
         (stripe_session_id, email, product_id, stripe_customer_id, subscription_id, subscription_status, current_period_end)
       VALUES ($1, lower($2), $3, $4, $5, $6, $7)
       ON CONFLICT (stripe_session_id) DO UPDATE SET email = excluded.email,
         product_id = excluded.product_id, stripe_customer_id = excluded.stripe_customer_id,
         subscription_id = excluded.subscription_id, subscription_status = excluded.subscription_status,
         current_period_end = excluded.current_period_end`,
      [input.sessionId, input.email, input.productId, input.stripeCustomerId ?? null,
        input.subscription?.id ?? null, input.subscription?.status ?? null,
        periodEndIso(input.subscription?.currentPeriodEnd)],
    )
    return { status: 'queued', detail: 'Pago registrado; se activará al crear la cuenta con ese correo.' }
  } catch {
    return { status: 'error', detail: 'No se pudo guardar el pago pendiente.' }
  }
}

export type EventClaimResult = 'claimed' | 'duplicate' | 'error'

export async function claimEvent(admin: Pool, id: string, type: string): Promise<EventClaimResult> {
  try {
    await admin.query('INSERT INTO stripe_events (id, type) VALUES ($1, $2)', [id, type])
    return 'claimed'
  } catch (error) {
    if ((error as { code?: string }).code === '23505') return 'duplicate'
    console.error('[webhook] no se pudo reclamar el evento', { id, error: error instanceof Error ? error.message : String(error) })
    return 'error'
  }
}

export async function releaseEventClaim(admin: Pool, id: string): Promise<boolean> {
  try {
    await admin.query('DELETE FROM stripe_events WHERE id = $1', [id])
    return true
  } catch (error) {
    console.error('[webhook] no se pudo liberar la reclamación del evento', { id, error: error instanceof Error ? error.message : String(error) })
    return false
  }
}

export async function deactivateSubscription(admin: Pool, userId: string, subscriptionId: string): Promise<DeliveryResult> {
  const client = await admin.connect()
  try {
    await client.query('BEGIN')
    const updated = await client.query(
      `UPDATE entitlements SET subscription_id = null, subscription_status = 'canceled',
         current_period_end = null, entitlement_reconciliation_required = false
       WHERE user_id = $1 AND subscription_id = $2 RETURNING user_id`,
      [userId, subscriptionId],
    )
    if (!updated.rowCount) {
      await client.query('COMMIT')
      return { status: 'granted', userId, detail: 'stale_subscription' }
    }
    await syncEntitlementEffectiveState(client, userId)
    await client.query('COMMIT')
    return { status: 'granted', userId }
  } catch (error) {
    await client.query('ROLLBACK')
    console.error('[fulfilment] cancelación de suscripción falló', error instanceof Error ? error.message : String(error))
    return { status: 'error', detail: 'No se pudo actualizar la suscripción.' }
  } finally {
    client.release()
  }
}
