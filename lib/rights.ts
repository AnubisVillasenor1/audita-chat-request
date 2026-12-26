import { and, desc, eq, inArray } from 'drizzle-orm'

import { db } from '@/lib/db'
import { rightsRecords } from '@/lib/db/schema'
import { getProviderRights, MUSIC_PROVIDER_CAPABILITIES, type ProviderRightsProfile } from '@/lib/music/capabilities'
import type { MusicProviderId } from '@/lib/music/types'

/**
 * Procedencia y derechos por resultado.
 *
 * Cada canción lista guarda con qué motor, modelo y licencia se produjo, si el
 * uso comercial está permitido, restringido o por verificar, y si hubo una
 * declaración de autoría sobre la letra. No sustituye asesoría legal: hace
 * visible la cadena para que la decisión no dependa de la memoria.
 */

export type RightsSource = 'browser-local' | 'provider-api' | 'worker'
export type CommercialUse = ProviderRightsProfile['commercialUse']

export type RightsRecord = typeof rightsRecords.$inferSelect

export interface RightsInput {
  userId: string
  songId: string
  artifactId?: string | null
  provider: string
  model?: string | null
  source: RightsSource
  hasLyrics?: boolean
}

const LOCAL_BROWSER_RIGHTS: ProviderRightsProfile = {
  licenseName: 'Motor local de Play & Go (render en navegador)',
  licenseUrl: null,
  commercialUse: 'unknown',
  consent: 'lyrics-declaration',
  note: 'La obra se sintetiza en tu equipo a partir de tu descripción y tus letras. Conserva evidencia de autoría; la plataforma no garantiza derechos sobre materiales de terceros.',
}

function workerRights(model: string | null | undefined): ProviderRightsProfile {
  if (!model || /musicgen/i.test(model)) {
    return {
      licenseName: 'MusicGen (Meta) — pesos según modelo del worker',
      licenseUrl: 'https://huggingface.co/facebook/musicgen-small',
      commercialUse: 'restricted',
      consent: 'not-required',
      note: 'El worker ejecuta MusicGen; los pesos de Meta son CC-BY-NC-4.0. Revisa la licencia antes de uso comercial.',
    }
  }
  return {
    licenseName: `Licencia del modelo ${model}`,
    licenseUrl: null,
    commercialUse: 'unknown',
    consent: 'not-required',
    note: 'Verifica la licencia del modelo ejecutado por el worker.',
  }
}

const DEMUCS_RIGHTS: ProviderRightsProfile = {
  licenseName: 'Demucs (separación de fuentes) — MIT',
  licenseUrl: 'https://github.com/facebookresearch/demucs/blob/main/LICENSE',
  commercialUse: 'allowed',
  consent: 'not-required',
  note: 'Demucs y sus pesos se publican bajo licencia MIT. Los stems derivan del audio original: conserva la licencia de la obra de entrada.',
}

export function resolveRightsProfile(
  provider: string,
  model?: string | null,
  env: Record<string, string | undefined> = process.env,
): ProviderRightsProfile {
  if (provider === 'local-browser') return LOCAL_BROWSER_RIGHTS
  if (provider === 'worker') return workerRights(model)
  if (provider === 'demucs') return DEMUCS_RIGHTS
  if (provider in MUSIC_PROVIDER_CAPABILITIES) return getProviderRights(provider as MusicProviderId, env)
  return {
    licenseName: `Licencia desconocida (${provider})`,
    licenseUrl: null,
    commercialUse: 'unknown',
    consent: 'lyrics-declaration',
    note: 'Proveedor no registrado en el inventario de capacidades; verifica su licencia.',
  }
}

export async function recordGenerationRights(input: RightsInput): Promise<RightsRecord> {
  const profile = resolveRightsProfile(input.provider, input.model)
  const consentRequired = Boolean(input.hasLyrics) && profile.consent === 'lyrics-declaration'
  const values = {
    userId: input.userId,
    songId: input.songId,
    artifactId: input.artifactId ?? null,
    provider: input.provider,
    model: input.model ?? null,
    source: input.source,
    licenseName: profile.licenseName,
    licenseUrl: profile.licenseUrl,
    commercialUse: profile.commercialUse,
    consentRequired,
    consentStatus: consentRequired ? 'declared_by_user' : 'not_required',
    consentNote: consentRequired
      ? 'El usuario declaró ser autor o tener permiso sobre la letra enviada; la plataforma no la verifica.'
      : null,
    termsSnapshot: {
      provider: input.provider,
      model: input.model ?? null,
      licenseName: profile.licenseName,
      licenseUrl: profile.licenseUrl,
      commercialUse: profile.commercialUse,
      capturedAt: new Date().toISOString(),
    },
    notes: profile.note,
  }

  const [existing] = await db
    .select({ id: rightsRecords.id })
    .from(rightsRecords)
    .where(
      and(
        eq(rightsRecords.songId, input.songId),
        eq(rightsRecords.userId, input.userId),
        eq(rightsRecords.provider, input.provider),
        eq(rightsRecords.source, input.source),
      ),
    )
    .limit(1)

  if (existing) {
    const [updated] = await db
      .update(rightsRecords)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(rightsRecords.id, existing.id))
      .returning()
    return updated
  }
  const [inserted] = await db.insert(rightsRecords).values(values).returning()
  return inserted
}

export async function getRightsForSong(userId: string, songId: string): Promise<RightsRecord[]> {
  return db
    .select()
    .from(rightsRecords)
    .where(and(eq(rightsRecords.userId, userId), eq(rightsRecords.songId, songId)))
    .orderBy(desc(rightsRecords.createdAt))
}

export async function getRightsForSongs(userId: string, songIds: string[]): Promise<Map<string, RightsRecord>> {
  const map = new Map<string, RightsRecord>()
  if (!songIds.length) return map
  const rows = await db
    .select()
    .from(rightsRecords)
    .where(and(eq(rightsRecords.userId, userId), inArray(rightsRecords.songId, songIds)))
    .orderBy(desc(rightsRecords.createdAt))
  for (const row of rows) if (!map.has(row.songId)) map.set(row.songId, row)
  return map
}

export const COMMERCIAL_USE_LABEL: Record<CommercialUse, string> = {
  allowed: 'Uso comercial permitido',
  restricted: 'Uso comercial restringido',
  unknown: 'Uso comercial por verificar',
}
