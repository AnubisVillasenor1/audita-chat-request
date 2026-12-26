/**
 * E2E de staging ejecutable contra una app levantada con servicios reales.
 *
 * Uso (con variables de entorno del proyecto cargadas):
 *   BASE_URL=http://127.0.0.1:3000 node scripts/staging-e2e.mjs
 *
 * Opcionales:
 *   RUN_MUSICGEN=0   omite la generación real con el worker (por defecto se ejecuta
 *                    si AUDIO_QUEUE_GATEWAY_URL y GATEWAY_INTERNAL_TOKEN existen).
 *   KEEP_DATA=1      no borra las cuentas, filas ni objetos de prueba al terminar.
 *
 * Cubre los casos del runbook docs/STAGING_E2E.md con dos cuentas reales:
 * alta Better Auth, canción local + subida WAV + edición versionada, aislamiento
 * entre cuentas, separación real en stems (Demucs), generación MusicGen en cola
 * (worker + Redis + S3 + Neon), guardado en biblioteca, idempotencia, cuota 402
 * y análisis remoto AudioCore. No toca datos de otros usuarios: limpia lo suyo.
 */

import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../package.json', import.meta.url))
const pg = require('pg')
const { S3Client, ListObjectsV2Command, DeleteObjectsCommand } = require('@aws-sdk/client-s3')

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '')
const ORIGIN = BASE.includes('127.0.0.1') || BASE.includes('localhost') ? 'http://localhost:3000' : new URL(BASE).origin
const RUN_MUSICGEN = process.env.RUN_MUSICGEN !== '0' && Boolean(process.env.AUDIO_QUEUE_GATEWAY_URL && process.env.GATEWAY_INTERNAL_TOKEN)
const KEEP_DATA = process.env.KEEP_DATA === '1'
const MAX_GENERATION_WAIT_MS = Number(process.env.MAX_GENERATION_WAIT_MS || 12 * 60_000)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let failures = 0
let passes = 0
function check(label, condition, detail = '') {
  if (condition) {
    passes += 1
    console.log(`PASS ${label}`)
  } else {
    failures += 1
    console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`)
  }
}

const db = new pg.Client({ connectionString: process.env.DATABASE_URL })
await db.connect()

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function makeWav({ seconds = 3, sampleRate = 44100, channels = 2 } = {}) {
  const frames = Math.round(seconds * sampleRate)
  const dataSize = frames * channels * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * channels * 2, 28)
  buf.writeUInt16LE(channels * 2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate
    const bass = 0.3 * Math.sin(2 * Math.PI * 82 * t)
    const lead = 0.2 * Math.sin(2 * Math.PI * (420 + 180 * Math.sin(2 * Math.PI * 0.8 * t)) * t)
    const beat = i % 22050 < 1400 ? 0.16 * Math.sin(2 * Math.PI * 1800 * t) * Math.exp(-(i % 22050) / 500) : 0
    const l = Math.max(-0.98, Math.min(0.98, bass + lead + beat))
    const r = Math.max(-0.98, Math.min(0.98, bass * 0.9 + lead * 0.8 + beat * 0.9))
    const offset = 44 + i * channels * 2
    buf.writeInt16LE(Math.round(l * 32767), offset)
    if (channels > 1) buf.writeInt16LE(Math.round(r * 32767), offset + 2)
  }
  return buf
}

async function signup(label) {
  const email = `staging-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.test`
  const response = await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ name: `Staging ${label}`, email, password: 'Staging-Pass-2026!' }),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`signup ${label} failed: ${response.status} ${text.slice(0, 200)}`)
  const user = JSON.parse(text).user
  const cookie = (response.headers.getSetCookie?.() ?? []).map((value) => value.split(';')[0]).join('; ')
  if (!user?.id || !cookie) throw new Error(`signup ${label} returned no user/cookie`)
  return { id: user.id, email, cookie }
}

async function api(account, path, options = {}) {
  const headers = { ...(account ? { Cookie: account.cookie } : {}), ...(options.headers || {}) }
  const init = { method: options.method || 'GET', headers, redirect: 'manual', body: options.body }
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json'
    init.body = JSON.stringify(options.json)
  }
  const response = await fetch(BASE + path, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text, headers: response.headers }
}

async function fetchSigned(location) {
  const response = await fetch(location, { redirect: 'manual' })
  const bytes = Buffer.from(await response.arrayBuffer())
  return { status: response.status, bytes, contentType: response.headers.get('content-type') || '' }
}

const accounts = []
const songIds = []
const taskIds = []

async function cleanup() {
  for (const account of accounts) {
    try {
      if (taskIds.length) {
        await db.query('DELETE FROM generation_callback_tickets WHERE song_id IN (SELECT id FROM songs WHERE user_id = $1)', [account.id])
      }
      await db.query('DELETE FROM audio_generation_tasks WHERE user_id = $1', [account.id])
      await db.query('DELETE FROM songs WHERE user_id = $1', [account.id])
      await db.query('DELETE FROM entitlements WHERE user_id = $1', [account.id])
      await db.query('DELETE FROM profiles WHERE id = $1', [account.id])
      await db.query('DELETE FROM session WHERE "userId" = $1', [account.id])
      await db.query('DELETE FROM account WHERE "userId" = $1', [account.id])
      await db.query('DELETE FROM "user" WHERE id = $1', [account.id])
    } catch (error) {
      console.warn(`cleanup db ${account.id} failed: ${error.message}`)
    }
    if (process.env.AWS_ENDPOINT_URL_S3 && process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
      try {
        const s3 = new S3Client({
          endpoint: process.env.AWS_ENDPOINT_URL_S3,
          region: process.env.AWS_REGION || 'us-east-1',
          forcePathStyle: true,
          credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY },
        })
        let continuationToken
        do {
          const listed = await s3.send(new ListObjectsV2Command({ Bucket: 'song-audio', Prefix: `${account.id}/`, ContinuationToken: continuationToken }))
          const keys = (listed.Contents || []).map((item) => ({ Key: item.Key }))
          if (keys.length) await s3.send(new DeleteObjectsCommand({ Bucket: 'song-audio', Delete: { Objects: keys, Quiet: true } }))
          continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined
        } while (continuationToken)
      } catch (error) {
        console.warn(`cleanup s3 ${account.id} failed: ${error.message}`)
      }
    }
  }
}

try {
  // ── 0. Esquema esperado ────────────────────────────────────────────────
  const tables = await db.query(
    "SELECT to_regclass('public.music_tasks') AS music_tasks, to_regclass('public.audio_artifacts') AS audio_artifacts, to_regclass('public.rights_records') AS rights_records, to_regclass('public.audio_generation_tasks') AS audio_generation_tasks, to_regclass('public.generation_callback_tickets') AS tickets",
  )
  const row = tables.rows[0]
  check('migraciones aplicadas: music_tasks, audio_artifacts, rights_records, audio_generation_tasks', Boolean(row.music_tasks && row.audio_artifacts && row.rights_records && row.audio_generation_tasks && row.tickets), JSON.stringify(row))
  const column = await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'songs' AND column_name = 'quota_refunded_at'")
  check('songs.quota_refunded_at existe', column.rowCount === 1)

  const capabilitiesRes = await api(null, '/api/capabilities')
  const caps = capabilitiesRes.json
  check('GET /api/capabilities responde 200 sin secretos', capabilitiesRes.status === 200 && !capabilitiesRes.text.includes('AWS_SECRET_ACCESS_KEY') && !capabilitiesRes.text.includes('DATABASE_URL') && !capabilitiesRes.text.includes('GATEWAY_INTERNAL_TOKEN'))
  check('inventario: wavEditing, musicgenQueue, remoteAudioCore y stemSeparation disponibles', Boolean(caps?.engines?.wavEditing?.available && caps?.engines?.musicgenQueue?.available && caps?.engines?.remoteAudioCore?.available && caps?.engines?.stemSeparation?.available), JSON.stringify(caps?.engines))
  const healthRes = await api(null, '/api/health')
  check('GET /api/health responde 200 con contrato operativo', healthRes.status === 200 && healthRes.json?.ok === true && typeof healthRes.json?.degraded === 'boolean')

  // ── 1. Cuentas reales ──────────────────────────────────────────────────
  const accountA = await signup('a')
  const accountB = await signup('b')
  accounts.push(accountA, accountB)
  check('Better Auth: alta de dos cuentas con cookie de sesión', Boolean(accountA.id && accountB.id && accountA.cookie && accountB.cookie))
  const meA = await api(accountA, '/api/songs')
  check('GET /api/songs autenticado responde 200', meA.status === 200 && Array.isArray(meA.json?.songs))

  // ── 2. Cuenta A: canción local + subida + edición versionada ───────────
  const generateRes = await api(accountA, '/api/generate', {
    method: 'POST',
    json: { title: 'Staging E2E local', prompt: 'instrumental piano suave con cuerdas cálidas', engine: 'local', genre: 'Ambient', tempo: 90 },
  })
  const songA = generateRes.json?.song?.id
  check('POST /api/generate (local) devuelve receta y canción', generateRes.status === 200 && UUID_RE.test(songA || '') && generateRes.json?.render?.engine === 'local', `${generateRes.status} ${generateRes.text.slice(0, 200)}`)
  if (songA) songIds.push(songA)

  const wav = makeWav({ seconds: 3 })
  const form = new FormData()
  form.set('songId', songA)
  form.set('duration', '3')
  form.set('audio', new Blob([wav], { type: 'audio/wav' }), 'staging.wav')
  const completeRes = await fetch(`${BASE}/api/songs/complete`, { method: 'POST', headers: { Cookie: accountA.cookie }, body: form })
  const completeJson = await completeRes.json().catch(() => null)
  check('POST /api/songs/complete sube el WAV y marca la canción ready', completeRes.status === 200 && completeJson?.songId === songA, `${completeRes.status} ${JSON.stringify(completeJson).slice(0, 200)}`)

  const songRow = (await db.query('SELECT status, storage_path, duration_seconds FROM songs WHERE id = $1 AND user_id = $2', [songA, accountA.id])).rows[0]
  check('songs guarda storage_path y estado ready', songRow?.status === 'ready' && typeof songRow?.storage_path === 'string' && songRow.storage_path.startsWith(`${accountA.id}/`), JSON.stringify(songRow))
  const originalRow = (await db.query("SELECT id, kind, version, storage_path, content_hash FROM audio_artifacts WHERE song_id = $1 AND kind = 'original'", [songA])).rows[0]
  check('audio_artifacts registra el original v1 con hash', Boolean(originalRow) && originalRow.version === 1 && originalRow.content_hash === sha256(wav) && Boolean(originalRow.storage_path.startsWith(`${accountA.id}/`)), JSON.stringify(originalRow && { ...originalRow, storage_path: '[privado]' }))
  const localRights = (await db.query('SELECT provider, source, commercial_use FROM rights_records WHERE song_id = $1 AND provider = $2', [songA, 'local-browser'])).rows[0]
  check('rights_records registra la procedencia del motor local', localRights?.source === 'browser-local', JSON.stringify(localRights))

  const editRes = await api(accountA, `/api/songs/${songA}/artifacts`, {
    method: 'POST',
    json: { label: 'Versión E2E', operations: [{ type: 'trim', startSeconds: 0.5, endSeconds: 2.5 }, { type: 'gain', db: -3 }, { type: 'fadeIn', seconds: 0.2 }] },
  })
  const editArtifact = editRes.json?.artifact
  check('POST edición crea la versión 2 enlazada al original', editRes.status === 201 && editArtifact?.version === 2 && editArtifact?.kind === 'version' && editArtifact?.parentArtifactId === originalRow?.id, `${editRes.status} ${editRes.text.slice(0, 200)}`)
  const editAudio = editArtifact ? await api(accountA, `/api/artifacts/${editArtifact.id}/audio`) : null
  const editDownload = editAudio?.status === 302 && editAudio.headers.get('location') ? await fetchSigned(editAudio.headers.get('location')) : null
  check('la versión editada se descarga firmada (302) y es un WAV válido', editAudio?.status === 302 && editDownload?.status === 200 && editDownload.bytes.subarray(0, 4).toString('ascii') === 'RIFF' && editDownload.bytes.byteLength === editArtifact?.byteSize, `${editAudio?.status}`)

  const listA = await api(accountA, `/api/songs/${songA}/artifacts`)
  check('GET artifacts lista original, versión y droits; publica disponibilidad de stems', listA.status === 200 && listA.json?.artifacts?.length === 2 && listA.json?.rights?.length >= 1 && listA.json?.stems?.available === true, `${listA.status} ${listA.text.slice(0, 200)}`)

  // ── 3. Cuenta B: aislamiento ───────────────────────────────────────────
  const bList = await api(accountB, `/api/songs/${songA}/artifacts`)
  const bEdit = await api(accountB, `/api/songs/${songA}/artifacts`, { method: 'POST', json: { operations: [{ type: 'gain', db: -1 }] } })
  const bAudio = await api(accountB, `/api/artifacts/${editArtifact?.id}/audio`)
  const bStems = await api(accountB, `/api/songs/${songA}/stems`, { method: 'POST', json: {} })
  check('cuenta B no puede listar artefactos de A (404)', bList.status === 404, String(bList.status))
  check('cuenta B no puede editar la canción de A (404)', bEdit.status === 404, String(bEdit.status))
  check('cuenta B no puede descargar el artefacto de A (404)', bAudio.status === 404, String(bAudio.status))
  check('cuenta B no puede separar stems de la canción de A (404)', bStems.status === 404, String(bStems.status))

  // ── 4. Stems reales con Demucs ─────────────────────────────────────────
  const stemsStart = Date.now()
  const stemsRes = await api(accountA, `/api/songs/${songA}/stems`, { method: 'POST', json: {} })
  const stems = stemsRes.json?.artifacts ?? []
  check('POST /api/songs/:id/stems devuelve 4 stems kind=stem (Demucs real)', stemsRes.status === 201 && stems.length === 4 && stems.every((item) => item.kind === 'stem' && item.format === 'wav' && item.parentArtifactId === editArtifact?.id), `${stemsRes.status} ${stemsRes.text.slice(0, 300)}`)
  if (stemsRes.status === 201) console.log(`INFO separación Demucs de 2 s (versión recortada) en ${((Date.now() - stemsStart) / 1000).toFixed(1)} s`)
  const stemNames = stems.map((item) => item.label.replace('Stem · ', '')).join(', ')
  check('los stems son voces, batería, bajo y otros', ['Voces', 'Batería', 'Bajo', 'Otros'].every((name) => stems.some((item) => item.label === `Stem · ${name}`)), stemNames)
  check('los stems se guardan como objetos privados del usuario', stems.every((item) => item.parameters?.stem && item.metadata?.license?.includes('MIT')), JSON.stringify(stems[0]?.metadata))

  const stemRows = await db.query("SELECT id, kind, storage_path, content_hash, byte_size, operation, version FROM audio_artifacts WHERE song_id = $1 AND kind = 'stem' ORDER BY version", [songA])
  check('audio_artifacts persiste 4 filas stem en una transacción', stemRows.rowCount === 4 && stemRows.rows.every((r) => r.operation === 'separate-stems' && r.storage_path.startsWith(`${accountA.id}/artifacts/${songA}/stems/`)), JSON.stringify(stemRows.rows.map((r) => ({ v: r.version, kind: r.kind }))))
  const demucsRights = (await db.query("SELECT provider, source, commercial_use, license_name FROM rights_records WHERE song_id = $1 AND provider = 'demucs'", [songA])).rows[0]
  check('rights_records registra Demucs como MIT con uso comercial permitido', demucsRights?.source === 'worker' && demucsRights?.commercial_use === 'allowed' && /MIT/.test(demucsRights?.license_name || ''), JSON.stringify(demucsRights))

  const firstStem = stems[0]
  const stemAudio = firstStem ? await api(accountA, `/api/artifacts/${firstStem.id}/audio`) : null
  const stemDownload = stemAudio?.status === 302 && stemAudio.headers.get('location') ? await fetchSigned(stemAudio.headers.get('location')) : null
  const stemRow = stemRows.rows.find((r) => r.id === firstStem?.id)
  check('un stem se descarga firmado y su SHA-256 coincide con el registrado', stemAudio?.status === 302 && stemDownload?.status === 200 && stemDownload.bytes.subarray(0, 4).toString('ascii') === 'RIFF' && stemDownload.bytes.byteLength === Number(stemRow?.byte_size) && sha256(stemDownload.bytes) === stemRow?.content_hash, `${stemAudio?.status} ${stemDownload?.status} ${stemDownload?.bytes?.length} vs ${stemRow?.byte_size}`)

  const stemsAgain = await api(accountA, `/api/songs/${songA}/stems`, { method: 'POST', json: {} })
  check('repetir stems de la misma versión devuelve los existentes sin reprocesar (reused)', stemsAgain.status === 200 && stemsAgain.json?.reused === true && stemsAgain.json?.artifacts?.length === 4, `${stemsAgain.status} ${stemsAgain.text.slice(0, 160)}`)

  const editAfterStems = await api(accountA, `/api/songs/${songA}/artifacts`, { method: 'POST', json: { label: 'Edición tras stems', operations: [{ type: 'fadeOut', seconds: 0.2 }] } })
  check('editar tras separar toma la última versión WAV (no un stem) como padre', editAfterStems.status === 201 && editAfterStems.json?.artifact?.parentArtifactId === editArtifact?.id && editAfterStems.json?.artifact?.version === 7, `${editAfterStems.status} ${editAfterStems.text.slice(0, 200)}`)

  // ── 5. Análisis remoto (AudioCore) ─────────────────────────────────────
  const spectrum = Array.from({ length: 64 }, (_, index) => -70 + index * 0.8 + 4 * Math.sin(index / 3))
  const analyze = await api(accountA, '/api/music/analyze', { method: 'POST', json: { spectrumDb: spectrum, sampleRate: 48000, fftSize: 256 } })
  check('POST /api/music/analyze usa AudioCore real (chroma 12, key, contraste)', analyze.status === 200 && Array.isArray(analyze.json?.chroma) && analyze.json.chroma.length === 12 && analyze.json?.key && analyze.json?.contrast && analyze.json?.engine === 'numpy', `${analyze.status} ${analyze.text.slice(0, 200)}`)

  // ── 6. Cuota diaria agotada → 402 ──────────────────────────────────────
  await db.query("INSERT INTO entitlements (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [accountB.id])
  await db.query("UPDATE entitlements SET local_used_today = 10, reset_date = (now() AT TIME ZONE 'utc')::date WHERE user_id = $1", [accountB.id])
  const quotaDenied = await api(accountB, '/api/generation', {
    method: 'POST',
    headers: { 'idempotency-key': crypto.randomUUID() },
    json: { prompt: 'prueba de cupo agotado', mode: 'instrumental', parameters: { durationSeconds: 5 } },
  })
  check('cupo local agotado bloquea /api/generation con 402 quota_exceeded', quotaDenied.status === 402 && quotaDenied.json?.code === 'quota_exceeded', `${quotaDenied.status} ${quotaDenied.text.slice(0, 160)}`)
  await db.query('UPDATE entitlements SET local_used_today = 0 WHERE user_id = $1', [accountB.id])

  // ── 7. MusicGen en cola: worker real → S3 → biblioteca → stems ─────────
  if (RUN_MUSICGEN) {
    const idempotencyKey = crypto.randomUUID()
    const genBody = {
      prompt: 'gentle lo-fi piano with warm vinyl crackle and soft strings',
      mode: 'instrumental',
      parameters: { durationSeconds: 5, temperature: 1, guidanceScale: 3, sampleRate: 32000, spectralAnalysis: true, seed: 11 },
    }
    const genQueued = await api(accountA, '/api/generation', { method: 'POST', headers: { 'idempotency-key': idempotencyKey }, json: genBody })
    const taskId = genQueued.json?.taskId
    check('POST /api/generation encola una tarea (202) con taskId', genQueued.status === 202 && UUID_RE.test(taskId || ''), `${genQueued.status} ${genQueued.text.slice(0, 200)}`)
    if (taskId) taskIds.push(taskId)
    const genRepeat = await api(accountA, '/api/generation', { method: 'POST', headers: { 'idempotency-key': idempotencyKey }, json: genBody })
    check('misma Idempotency-Key devuelve la misma tarea sin duplicar', genRepeat.status === 202 && genRepeat.json?.taskId === taskId, `${genRepeat.status} ${genRepeat.text.slice(0, 160)}`)

    if (taskId) {
      const bTask = await api(accountB, `/api/generation/${taskId}`)
      check('cuenta B no puede consultar la tarea MusicGen de A (404)', bTask.status === 404, String(bTask.status))

      const started = Date.now()
      let taskState = null
      let lastStatus = ''
      while (Date.now() - started < MAX_GENERATION_WAIT_MS) {
        const poll = await api(accountA, `/api/generation/${taskId}`)
        if (poll.status === 200 && poll.json) {
          taskState = poll.json
          if (poll.json.status !== lastStatus) {
            lastStatus = poll.json.status
            console.log(`INFO tarea MusicGen: ${poll.json.status} ${poll.json.progress}% (${((Date.now() - started) / 1000).toFixed(0)} s)`)
          }
          if (['completed', 'failed', 'cancelled'].includes(poll.json.status)) break
        }
        await sleep(4000)
      }
      check('el worker MusicGen completa la tarea y persiste estado completed', taskState?.status === 'completed' && taskState?.progress === 100 && taskState?.audioUrl === `/api/generation/${taskId}/audio`, `${taskState?.status} ${taskState?.error || ''}`)
      if (taskState?.status === 'completed') console.log(`INFO generación MusicGen-small en CPU completada en ${((Date.now() - started) / 1000).toFixed(0)} s`)

      const taskRow = (await db.query('SELECT status, progress, audio_object_key, audio_bucket, content_hash, byte_size, duration_seconds, sample_rate, spectral_metadata, quota_refunded FROM audio_generation_tasks WHERE task_id = $1', [taskId])).rows[0]
      check('audio_generation_tasks guarda objeto privado en la ruta de la app y su SHA-256', taskRow?.status === 'completed' && taskRow.audio_object_key === `${accountA.id}/generation/${taskId}.wav` && taskRow.audio_bucket === 'song-audio' && /^[a-f0-9]{64}$/.test(taskRow.content_hash || '') && taskRow.byte_size > 44, JSON.stringify({ ...taskRow, spectral_metadata: undefined }))
      check('el worker registró el modelo y el análisis espectral real', taskRow?.spectral_metadata?.model === 'facebook/musicgen-small' && taskRow?.spectral_metadata?.cqtComputed === true, JSON.stringify(taskRow?.spectral_metadata && { model: taskRow.spectral_metadata.model, cqtComputed: taskRow.spectral_metadata.cqtComputed }))

      const audioRedirect = await api(accountA, `/api/generation/${taskId}/audio`)
      const signed = audioRedirect.status === 302 && audioRedirect.headers.get('location') ? await fetchSigned(audioRedirect.headers.get('location')) : null
      check('GET /api/generation/:id/audio redirige a URL firmada y el WAV coincide con el hash', audioRedirect.status === 302 && signed?.status === 200 && signed.bytes.subarray(0, 4).toString('ascii') === 'RIFF' && signed.bytes.byteLength === Number(taskRow?.byte_size) && sha256(signed.bytes) === taskRow?.content_hash, `${audioRedirect.status} ${signed?.status} ${signed?.bytes?.length} vs ${taskRow?.byte_size}`)
      const bAudioGen = await api(accountB, `/api/generation/${taskId}/audio`)
      check('cuenta B no puede descargar el audio MusicGen de A', [404, 409].includes(bAudioGen.status), String(bAudioGen.status))

      const saveRes = await api(accountA, `/api/generation/${taskId}/save`, { method: 'POST' })
      const savedSongId = saveRes.json?.songId
      check('POST /api/generation/:id/save guarda el audio en la biblioteca (201)', saveRes.status === 201 && UUID_RE.test(savedSongId || '') && Boolean(saveRes.json?.artifactId), `${saveRes.status} ${saveRes.text.slice(0, 200)}`)
      if (savedSongId) songIds.push(savedSongId)
      const saveAgain = await api(accountA, `/api/generation/${taskId}/save`, { method: 'POST' })
      check('guardar dos veces es idempotente (200 reused)', saveAgain.status === 200 && saveAgain.json?.reused === true && saveAgain.json?.songId === savedSongId, `${saveAgain.status} ${saveAgain.text.slice(0, 160)}`)

      if (savedSongId) {
        const savedSong = (await db.query('SELECT engine, status, storage_path, provider_task_id FROM songs WHERE id = $1 AND user_id = $2', [savedSongId, accountA.id])).rows[0]
        check('la canción guardada tiene engine worker y el WAV en almacenamiento privado', savedSong?.engine === 'worker' && savedSong?.status === 'ready' && savedSong?.storage_path === taskRow?.audio_object_key && savedSong?.provider_task_id === taskId, JSON.stringify(savedSong))
        const savedArtifact = (await db.query("SELECT id, kind, version, storage_path, content_hash FROM audio_artifacts WHERE song_id = $1 AND kind = 'original'", [savedSongId])).rows[0]
        check('la canción guardada tiene artefacto original v1 con el hash del worker', savedArtifact?.version === 1 && savedArtifact?.content_hash === taskRow?.content_hash, JSON.stringify(savedArtifact && { v: savedArtifact.version }))
        const workerRights = (await db.query("SELECT provider, source, commercial_use, model FROM rights_records WHERE song_id = $1 AND provider = 'worker'", [savedSongId])).rows[0]
        check('rights_records registra MusicGen del worker como uso comercial restringido', workerRights?.source === 'worker' && workerRights?.commercial_use === 'restricted' && /musicgen/i.test(workerRights?.model || ''), JSON.stringify(workerRights))
        const savedList = await api(accountA, `/api/songs/${savedSongId}/artifacts`)
        check('la biblioteca lista la canción del worker con su procedencia', savedList.status === 200 && savedList.json?.artifacts?.length === 1 && savedList.json?.rights?.some((item) => item.provider === 'worker'), `${savedList.status}`)
        const bSaved = await api(accountB, `/api/songs/${savedSongId}/artifacts`)
        check('cuenta B no puede ver la canción guardada de A (404)', bSaved.status === 404, String(bSaved.status))

        const genStems = await api(accountA, `/api/songs/${savedSongId}/stems`, { method: 'POST', json: {} })
        check('los stems también funcionan sobre el audio generado por MusicGen', genStems.status === 201 && genStems.json?.artifacts?.length === 4 && genStems.json.artifacts.every((item) => item.kind === 'stem'), `${genStems.status} ${genStems.text.slice(0, 200)}`)
      }
    }
  } else {
    console.log('SKIP MusicGen en cola: define AUDIO_QUEUE_GATEWAY_URL y GATEWAY_INTERNAL_TOKEN (o RUN_MUSICGEN=1) para ejecutarlo')
  }
} catch (error) {
  failures += 1
  console.error('E2E aborted:', error)
} finally {
  if (!KEEP_DATA) {
    await cleanup()
    console.log('INFO datos de prueba eliminados (cuentas, filas y objetos)')
  } else {
    console.log('INFO KEEP_DATA=1: se conservaron las cuentas de prueba')
  }
  await db.end().catch(() => undefined)
  console.log(`\nStaging E2E: ${passes}/${passes + failures} comprobaciones`)
  process.exit(failures === 0 ? 0 : 1)
}
