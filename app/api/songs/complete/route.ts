import { createHash } from 'node:crypto'
import { and, eq, ne } from 'drizzle-orm'
import { NextResponse } from 'next/server'

import { AUDIO_HEADER_BYTES, verifyAudioHeader } from '@/lib/audio-file-signature.mjs'
import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { songs } from '@/lib/db/schema'
import { recordStoredOriginal } from '@/lib/music/settlement'
import { deletePrivateAudio, signPrivateAudio, storePrivateAudio } from '@/lib/storage'
import { enforcePolicy } from '@/lib/rate-limit'

export const runtime = 'nodejs'

/** Un render local de 3-4 minutos no pasa de esto en WAV; 25 MB es el techo del bucket. */
const MAX_BYTES = 25 * 1024 * 1024

/** Un día basta para escuchar; la biblioteca renueva la firma en cada listado. */
const SIGNED_URL_TTL_SECONDS = 3600

/** Datos de una sola cuenta, con URL firmada incluida: nada intermedio debe guardarlo. */
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const

const ALLOWED_TYPES: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
}

/**
 * Extensión derivada del MIME declarado. Si no coincide con los tipos que
 * acepta el bucket se rechaza antes de subir: un archivo disfrazado ocuparía
 * espacio en la carpeta de un usuario sin reproducirse nunca.
 */
function extensionFor(type: string): string | null {
  return ALLOWED_TYPES[type] ?? null
}

/**
 * Cierre del círculo del motor local.
 *
 * `/api/generate` con `engine: 'local'` devuelve una receta; el navegador la
 * renderiza con Tone.js y sube el resultado aquí. Sin esta ruta los 1.700
 * líneas del motor propio no llegaban a ningún sitio: el arreglo se reproducía
 * en vivo y se perdía al cerrar la pestaña, así que "crear música gratis"
 * terminaba en una biblioteca vacía.
 *
 * La subida la hace el cliente con la sesión del usuario, no con
 * `service_role`: la política de Storage exige que la ruta empiece por su
 * propio UUID, y esa es exactamente la comprobación que queremos que siga
 * valiendo.
 */
export async function POST(request: Request) {
  const user = await getRequestUser(request)
  if (!user) return NextResponse.json({ error: 'Inicia sesión para guardar tu canción.', code: 'unauthorized' }, { status: 401 })

  const rateLimited = await enforcePolicy(
    request,
    'songs.complete',
    'Demasiadas subidas seguidas. Espera un minuto antes de guardar otra canción.',
    PRIVATE_HEADERS,
    user.id,
  )
  if (rateLimited) return rateLimited

  const form = await request.formData().catch(() => null)
  if (!form) return NextResponse.json({ error: 'Envía el audio como multipart.', code: 'invalid_request' }, { status: 400 })

  const songId = String(form.get('songId') ?? '')
  if (!/^[0-9a-f-]{36}$/i.test(songId)) {
    return NextResponse.json({ error: 'Identificador de canción inválido.', code: 'invalid_request' }, { status: 400 })
  }

  const file = form.get('audio')
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'Falta el archivo de audio.', code: 'missing_audio' }, { status: 400 })
  }
  if (file.size === 0) return NextResponse.json({ error: 'El audio llegó vacío.', code: 'empty_audio' }, { status: 400 })
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: 'El audio supera el límite de 25 MB.', code: 'audio_too_large', limit: 26214400 }, { status: 413 })
  }

  const extension = extensionFor(file.type)
  if (!extension) {
    return NextResponse.json({ error: `Formato no admitido: ${file.type || 'desconocido'}.`, code: 'unsupported_media_type', allowed: Object.keys(ALLOWED_TYPES) }, { status: 415 })
  }

  // El MIME de multipart lo declara el cliente. Se comprueba el contenedor
  // real en los primeros bytes para que un ejecutable renombrado no llegue al
  // bucket compartido.
  const headerBytes = new Uint8Array(await file.slice(0, AUDIO_HEADER_BYTES).arrayBuffer())
  const headerCheck = verifyAudioHeader(headerBytes, file.type)
  if (!headerCheck.ok) {
    console.warn('[songs/complete] cabecera de audio rechazada', {
      reason: headerCheck.reason,
      detected: headerCheck.detected,
      expected: headerCheck.expected,
    })
    return NextResponse.json(
      {
        error: 'El contenido del archivo no coincide con el formato declarado.',
        code: 'content_type_mismatch',
      },
      { status: 415 },
    )
  }
  const rawDuration = Number(form.get('duration'))
  if (!Number.isFinite(rawDuration) || rawDuration <= 0 || rawDuration >= 3600) {
    return NextResponse.json({ error: 'La duración del audio no es válida.', code: 'invalid_duration' }, { status: 400 })
  }
  const duration = Math.round(rawDuration * 100) / 100

  // La fila tiene que existir y ser del usuario. Se consulta con su propio
  // cliente: RLS ya filtra por dueño, así que un songId ajeno devuelve null.
  // También se filtra por user_id en el código (defensa en profundidad).
  const [song] = await db.select({ id: songs.id, status: songs.status, engine: songs.engine })
    .from(songs)
    .where(and(eq(songs.id, songId), eq(songs.userId, user.id)))
    .limit(1)

  if (!song) return NextResponse.json({ error: 'Esa canción no existe en tu biblioteca.', code: 'not_found' }, { status: 404 })
  if (song.engine !== 'local') {
    // El audio del proveedor llega por su callback; subirlo por aquí permitiría
    // pisar el resultado de una tarea que aún está en curso.
    return NextResponse.json({ error: 'Esa canción pertenece al estudio con voces.', code: 'engine_mismatch' }, { status: 409 })
  }
  if (song.status === 'ready') {
    return NextResponse.json({ error: 'La canción ya está guardada.', code: 'already_ready' }, { status: 409 })
  }
  if (song.status === 'error') {
    return NextResponse.json({ error: 'El proyecto quedó en error; créalo de nuevo.', code: 'needs_recreate' }, { status: 409 })
  }

  const path = `${user.id}/${songId}.${extension}`
  let signedUrl: string
  let audioBytes: Uint8Array
  try {
    audioBytes = new Uint8Array(await file.arrayBuffer())
    await storePrivateAudio(user.id, path, audioBytes, file.type)
    signedUrl = await signPrivateAudio(user.id, path, SIGNED_URL_TTL_SECONDS)
  } catch (error) {
    console.error('[songs/complete] subida/firma en almacenamiento privado falló', error instanceof Error ? error.message : String(error))
    return NextResponse.json(
      { error: 'No pudimos guardar tu audio. Inténtalo otra vez.', code: 'storage_error' },
      { status: 502 },
    )
  }

  const [updated] = await db.update(songs).set({
    status: 'ready',
    audioUrl: signedUrl,
    storagePath: path,
    durationSeconds: String(duration),
    updatedAt: new Date(),
  }).where(and(
    eq(songs.id, songId),
    eq(songs.userId, user.id),
    eq(songs.engine, 'local'),
    ne(songs.status, 'ready'),
    ne(songs.status, 'error'),
  )).returning({ id: songs.id })

  if (!updated) {
    try {
      await deletePrivateAudio(user.id, path)
    } catch (error) {
      console.error('[songs/complete] no se pudo limpiar audio sin fila', error instanceof Error ? error.message : String(error))
    }
    return NextResponse.json({ error: 'La canción cambió mientras guardábamos el audio.', code: 'update_failed' }, { status: 409 })
  }

  // Procedencia y artefacto original: si falla el registro, la canción ya está
  // guardada y el archivo sigue siendo reproducible; se avisa en logs.
  try {
    await recordStoredOriginal({
      userId: user.id,
      songId,
      provider: 'local-browser',
      model: 'play-and-go-browser-engine',
      storagePath: path,
      source: 'browser-local',
      byteSize: audioBytes.byteLength,
      contentHash: createHash('sha256').update(audioBytes).digest('hex'),
      durationSeconds: duration,
      metadata: { engine: 'local-browser', render: 'client-tone' },
    })
  } catch (error) {
    console.error('[songs/complete] no se pudo registrar artefacto/derechos', error instanceof Error ? error.message : String(error))
  }

  return NextResponse.json(
    {
      songId,
      storagePath: path,
      audioUrl: signedUrl,
      expiresAt: Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS,
    },
    { headers: PRIVATE_HEADERS },
  )
}
