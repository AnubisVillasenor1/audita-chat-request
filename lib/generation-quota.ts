import { pool } from '@/lib/db'

export type GenerationQuotaResult = {
  allowed: boolean
  limit: number
  used: number
  reason: string | null
}

export async function reserveGenerationQuota(userId: string, engine: 'local' | 'provider'): Promise<GenerationQuotaResult> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('INSERT INTO entitlements (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId])
    const result = await client.query<{
      plan: string
      base_plan: string
      used_today: number
      local_used_today: number
      reset_date: string
      subscription_id: string | null
      subscription_status: string | null
      current_period_end: Date | null
      extension_expires_at: Date | null
      entitlement_reconciliation_required: boolean
    }>('SELECT plan, base_plan, used_today, local_used_today, reset_date::text, subscription_id, subscription_status, current_period_end, extension_expires_at, entitlement_reconciliation_required FROM entitlements WHERE user_id = $1 FOR UPDATE', [userId])
    const entitlement = result.rows[0]
    if (!entitlement) throw new Error('Entitlement row missing after insert.')
    const resetDate = await client.query<{ today: string }>("SELECT (now() AT TIME ZONE 'utc')::date::text AS today")
    const today = resetDate.rows[0].today
    let usedToday = Number(entitlement.used_today)
    let localUsedToday = Number(entitlement.local_used_today)
    if (entitlement.reset_date !== today) {
      usedToday = 0
      localUsedToday = 0
      await client.query('UPDATE entitlements SET used_today = 0, local_used_today = 0, reset_date = $2 WHERE user_id = $1', [userId, today])
    }

    const now = Date.now()
    const proActive = !entitlement.entitlement_reconciliation_required && Boolean(entitlement.subscription_id) && ['active', 'trialing', 'past_due'].includes(entitlement.subscription_status ?? '') && Boolean(entitlement.current_period_end) && new Date(entitlement.current_period_end!).getTime() > now
    const courseActive = entitlement.base_plan === 'enrolled'
    const extensionActive = !entitlement.entitlement_reconciliation_required && Boolean(entitlement.extension_expires_at) && new Date(entitlement.extension_expires_at!).getTime() > now
    const providerLimit = proActive ? 20 : courseActive && extensionActive ? 10 : courseActive ? 2 : extensionActive ? 10 : 0
    const localLimit = proActive ? 100 : courseActive && extensionActive ? 40 : courseActive ? 20 : extensionActive ? 40 : 10
    const limit = engine === 'local' ? localLimit : providerLimit
    const used = engine === 'local' ? localUsedToday : usedToday
    let reason: string | null = null
    if (engine === 'provider' && entitlement.entitlement_reconciliation_required && !courseActive) reason = 'Tu acceso de pago requiere revisión antes de usar generaciones con proveedor.'
    else if (limit <= 0) reason = engine === 'provider' ? 'Tu inscripción o extensión no está activa.' : null
    else if (used >= limit) reason = engine === 'local' ? 'Ya usaste las composiciones locales de hoy. Vuelve mañana o sube de plan.' : 'Tu cupo diario está agotado. Activa una extensión o vuelve mañana.'

    await client.query(`UPDATE entitlements SET plan = $2, active = $3, daily_limit = $4, local_daily_limit = $5, access_expires_at = $6, updated_at = now() WHERE user_id = $1`, [userId, proActive ? 'pro' : courseActive ? 'enrolled' : extensionActive ? 'extension' : 'free', proActive || courseActive || extensionActive, providerLimit, localLimit, extensionActive && !courseActive && !proActive ? entitlement.extension_expires_at : null])
    if (!reason) {
      if (engine === 'local') await client.query('UPDATE entitlements SET local_used_today = local_used_today + 1 WHERE user_id = $1', [userId])
      else await client.query('UPDATE entitlements SET used_today = used_today + 1 WHERE user_id = $1', [userId])
    }
    await client.query('COMMIT')
    return { allowed: !reason, limit, used: reason ? used : used + 1, reason }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function refundGenerationQuota(userId: string, engine: 'local' | 'provider') {
  const field = engine === 'local' ? 'local_used_today' : 'used_today'
  await pool.query(`UPDATE entitlements SET ${field} = greatest(${field} - 1, 0), updated_at = now() WHERE user_id = $1`, [userId])
}

/**
 * Devolución idempotente ligada a un intento de canción.
 *
 * Antes, dos callbacks de error (reintento del proveedor, o error + reintento
 * manual) devolvían el cupo dos veces. La marca `songs.quota_refunded_at` se
 * escribe en la misma transacción que descuenta: como mucho se devuelve una
 * unidad por intento. Un reintento manual limpia la marca al reservar de nuevo.
 */
export async function refundGenerationQuotaOnce(
  songId: string,
  userId: string,
  engine: 'local' | 'provider',
): Promise<boolean> {
  const field = engine === 'local' ? 'local_used_today' : 'used_today'
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const marked = await client.query<{ id: string }>(
      'UPDATE songs SET quota_refunded_at = now(), updated_at = now() WHERE id = $1 AND user_id = $2 AND quota_refunded_at IS NULL RETURNING id',
      [songId, userId],
    )
    if (!marked.rowCount) {
      await client.query('ROLLBACK')
      return false
    }
    await client.query(
      `UPDATE entitlements SET ${field} = greatest(${field} - 1, 0), updated_at = now() WHERE user_id = $1`,
      [userId],
    )
    await client.query('COMMIT')
    return true
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
