/**
 * Contratos estáticos de autenticación y aislamiento por usuario.
 *
 * No sustituye a una prueba con dos cuentas reales: verifica que el código
 * mantiene las propiedades que impiden leer o escribir datos de otra cuenta
 * sobre Better Auth + Drizzle + almacenamiento privado. Está en CI para que una
 * refactorización no elimine el filtro por `userId` sin que nadie lo note.
 *
 * Ejecutar con `node scripts/verify-auth-isolation.mjs`.
 */

import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const paths = {
  task: 'app/api/task/[taskId]/route.ts',
  songs: 'app/api/songs/route.ts',
  complete: 'app/api/songs/complete/route.ts',
  progress: 'app/api/progress/route.ts',
  entitlement: 'app/api/entitlement/route.ts',
  generate: 'app/api/generate/route.ts',
  checkout: 'app/api/checkout/route.ts',
  exam: 'app/api/exam/route.ts',
  evaluate: 'app/api/advanced-audio/evaluate/route.ts',
  schema: 'lib/db/schema.ts',
  storage: 'lib/storage.ts',
  webhook: 'app/api/stripe/webhook/route.ts',
  callback: 'app/api/generate/callback/route.ts',
  unifiedCallback: 'app/api/callback/route.ts',
  voiceProfiles: 'app/api/voice/profiles/route.ts',
  voiceGenerate: 'app/api/voice/generate/route.ts',
  voiceStatus: 'app/api/voice/generate/[taskId]/route.ts',
  voiceAudio: 'app/api/voice/generate/[taskId]/audio/route.ts',
}

const files = Object.fromEntries(
  await Promise.all(
    Object.entries(paths).map(async ([key, path]) => [
      key,
      await readFile(new URL('../' + path, import.meta.url), 'utf8'),
    ]),
  ),
)

/** Recorre todas las rutas de API para comprobar que ninguna confía en el cliente. */
async function readAllRoutes(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await readAllRoutes(full)))
    else if (entry.name === 'route.ts') out.push(full)
  }
  return out
}

const routeFiles = await readAllRoutes(fileURLToPath(new URL('../app/api', import.meta.url)))
const routeSources = await Promise.all(
  routeFiles.map(async (file) => ({ file: file.replace(/\\/g, '/'), text: await readFile(file, 'utf8') })),
)

/** Identificadores de usuario que llegan desde el cuerpo o el query. */
const clientSuppliedUser = /(?<![\w$])(?:body|payload|data|input|parsed\.value)\s*(?:\?\.|\.)\s*(?:userId|user_id)\b|searchParams\.get\(\s*['"](?:userId|user_id)['"]\s*\)/

const checks = [
  [
    'el estado de una tarea se filtra por dueño y por task id',
    files.task.includes('getRequestUser(request)') &&
      /where\(and\(eq\(songs\.providerTaskId, id\), eq\(songs\.userId, user\.id\)\)\)/.test(files.task),
  ],
  [
    'la biblioteca sólo lista canciones del usuario autenticado',
    files.songs.includes('getRequestUser(request)') &&
      files.songs.includes('.where(eq(songs.userId, user.id))') &&
      files.songs.includes('.where(and(eq(songs.id, songId), eq(songs.userId, user.id)))'),
  ],
  [
    'la subida comprueba propiedad antes de escribir en almacenamiento privado',
    files.complete.includes('getRequestUser(request)') &&
      files.complete.includes('.where(and(eq(songs.id, songId), eq(songs.userId, user.id)))') &&
      files.complete.includes('${user.id}/${songId}.') &&
      files.complete.includes('PRIVATE_HEADERS'),
  ],
  [
    'el progreso escribe con el id de la sesión y consultas parametrizadas',
    files.progress.includes('getRequestUser(request)') &&
      files.progress.includes('[user.id, parsed.value.lessonId.trim()]') &&
      !/p_owner|user_id\s*=\s*\$\{/.test(files.progress),
  ],
  [
    'el plan se lee filtrando por el usuario de la sesión',
    files.entitlement.includes('getRequestUser(request)') &&
      files.entitlement.includes('.where(eq(entitlements.userId, user.id))'),
  ],
  [
    'la generación actualiza la canción filtrando por dueño',
    files.generate.includes('getRequestUser(request)') &&
      files.generate.includes('eq(songs.userId, user.id)') &&
      files.generate.includes('ownerId: user.id'),
  ],
  [
    'checkout, examen y evaluación exigen sesión (401)',
    [files.checkout, files.exam, files.evaluate].every(
      (text) => text.includes('getRequestUser(request)') && text.includes('status: 401'),
    ),
  ],
  [
    'ninguna ruta acepta un user id enviado por el cliente',
    routeSources.every(({ text }) => !clientSuppliedUser.test(text)),
    () => routeSources.filter(({ text }) => clientSuppliedUser.test(text)).map(({ file }) => file).join(', '),
  ],
  [
    'las tablas de datos personales pertenecen a una cuenta por user_id',
    ['songs', 'entitlements', 'voice_profiles', 'voice_generations', 'voice_consents', 'exam_attempts', 'certificates', 'creator_profiles', 'growth_plans', 'monetization_opportunities']
      .every((table) => files.schema.includes(`pgTable('${table}'`)) &&
      files.schema.includes("text('user_id')"),
  ],
  [
    'el almacenamiento privado exige la carpeta del dueño',
    files.storage.includes('assertPrivateKey(key, ownerId)') &&
      files.storage.includes('key.startsWith(`${ownerId}/`)') &&
      files.storage.includes('storePrivateAudio(ownerId: string'),
  ],
  [
    'los perfiles de voz requieren sesión y consentimiento explícito',
    files.voiceProfiles.includes('getRequestUser(request)') &&
      files.voiceProfiles.includes('consentAccepted !== true') &&
      files.voiceProfiles.includes('isConsented: true') &&
      files.voiceProfiles.includes('eq(voiceProfiles.userId, user.id)'),
  ],
  [
    'la generación vocal es idempotente, limitada a la cuenta y privada',
    files.voiceGenerate.includes("request.headers.get('Idempotency-Key')") &&
      files.voiceGenerate.includes('eq(voiceGenerations.userId, user.id)') &&
      files.voiceGenerate.includes('eq(voiceProfiles.userId, user.id)') &&
      files.voiceGenerate.includes('`${user.id}/voice/${taskId}.${extension}`'),
  ],
  [
    'la descarga de audio vocal valida dueño y responde sin caché pública',
    files.voiceAudio.includes('getRequestUser(request)') &&
      files.voiceAudio.includes('eq(voiceGenerations.userId, user.id)') &&
      files.voiceAudio.includes('startsWith(`${user.id}/voice/`)') &&
      files.voiceAudio.includes("'Cache-Control': 'private, no-store'"),
  ],
  [
    'el estado vocal consulta sólo registros del usuario autenticado',
    files.voiceStatus.includes('getRequestUser(request)') &&
      files.voiceStatus.includes('eq(voiceGenerations.userId, user.id)'),
  ],
  [
    'webhook y callbacks no confían en un dueño enviado por el cliente',
    !clientSuppliedUser.test(files.webhook) &&
      !clientSuppliedUser.test(files.callback) &&
      !clientSuppliedUser.test(files.unifiedCallback) &&
      files.webhook.includes('constructEvent') &&
      files.callback.includes('verifyCallbackSignature'),
  ],
]

let failures = 0
for (const [label, passed, detail] of checks) {
  console.log((passed ? 'PASS ' : 'FAIL ') + label + (!passed && detail ? ' -> ' + detail() : ''))
  if (!passed) failures += 1
}

assert.equal(failures, 0, failures + ' authentication isolation checks failed')
console.log('Authentication isolation checks passed: ' + checks.length + '/' + checks.length)
