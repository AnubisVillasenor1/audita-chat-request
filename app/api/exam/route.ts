import { NextResponse } from 'next/server'
import { randomBytes } from 'crypto'

import { getRequestUser } from '@/lib/auth-session'
import { db } from '@/lib/db'
import { certificates, examAttempts } from '@/lib/db/schema'
import { EXAM_QUESTIONS, EXAM_PASS_PERCENT, examPublicQuestions, gradeExam } from '@/lib/exam'
import { enforcePolicy } from '@/lib/rate-limit'

export const runtime = 'nodejs'

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const
const QUESTION_IDS = new Set(EXAM_QUESTIONS.map((question) => question.id))

/**
 * Examen del curso (20 preguntas, 70% para aprobar).
 *
 * GET → preguntas públicas sin clave.
 * POST → autentica al estudiante, valida las respuestas contra el catálogo
 * del servidor, califica con la clave privada y escribe en Neon con Drizzle.
 * La identidad jamás se toma del cuerpo del cliente.
 */
export async function GET() {
  return NextResponse.json(
    { questions: examPublicQuestions(), passPercent: EXAM_PASS_PERCENT },
    { headers: PRIVATE_HEADERS },
  )
}

export async function POST(request: Request) {
  const user = await getRequestUser(request)
  if (!user) {
    return NextResponse.json(
      { error: 'Inicia sesión para presentar el examen.', code: 'unauthorized' },
      { status: 401, headers: PRIVATE_HEADERS },
    )
  }

  const rateLimited = await enforcePolicy(
    request,
    'exam.submit',
    'Demasiados envíos de examen. Espera un minuto antes de reintentar.',
    PRIVATE_HEADERS,
    user.id,
  )
  if (rateLimited) return rateLimited

  const contentLengthHeader = request.headers.get('content-length')
  const declaredLength = contentLengthHeader ? Number(contentLengthHeader) : 0
  if (Number.isFinite(declaredLength) && declaredLength > 16_384) {
    return NextResponse.json(
      { error: 'El envío del examen excede el tamaño permitido.', code: 'payload_too_large' },
      { status: 413, headers: PRIVATE_HEADERS },
    )
  }

  // Cap the streamed body too; Content-Length can be absent or untrusted.
  if (!request.body) {
    return NextResponse.json(
      { error: 'Envía las respuestas del examen.', code: 'invalid_request' },
      { status: 400, headers: PRIVATE_HEADERS },
    )
  }
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let bodyText = ''
  let receivedBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      receivedBytes += value.byteLength
      if (receivedBytes > 16_384) {
        await reader.cancel()
        return NextResponse.json(
          { error: 'El envío del examen excede el tamaño permitido.', code: 'payload_too_large' },
          { status: 413, headers: PRIVATE_HEADERS },
        )
      }
      bodyText += decoder.decode(value, { stream: true })
    }
    bodyText += decoder.decode()
  } catch {
    return NextResponse.json(
      { error: 'No pudimos leer el envío del examen.', code: 'invalid_request' },
      { status: 400, headers: PRIVATE_HEADERS },
    )
  }

  const body = (() => {
    try {
      return JSON.parse(bodyText) as { answers?: unknown } | null
    } catch {
      return null
    }
  })()
  const raw = body?.answers
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return NextResponse.json(
      { error: 'Envía las respuestas del examen en un objeto válido.', code: 'invalid_request' },
      { status: 400, headers: PRIVATE_HEADERS },
    )
  }

  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length === 0 || entries.some(([id, value]) =>
    !QUESTION_IDS.has(id) || typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 2
  )) {
    return NextResponse.json(
      { error: 'Hay respuestas desconocidas o índices de opción inválidos.', code: 'invalid_answers' },
      { status: 400, headers: PRIVATE_HEADERS },
    )
  }

  const answers: Record<string, number> = {}
  for (const [id, value] of entries) answers[id] = value as number

  // La clave nunca sale del servidor y la puntuación no se acepta del cliente.
  const { score, passed, correct } = gradeExam(answers)

  // Los intentos y las constancias se escriben solo desde el servidor.
  // La sesión verificada determina user.id; el cliente no puede elegir el dueño.
  let attemptId: string
  try {
    const [attempt] = await db
      .insert(examAttempts)
      .values({ userId: user.id, score, passed, answers })
      .returning({ id: examAttempts.id })
    if (!attempt) throw new Error('exam attempt insert returned no row')
    attemptId = attempt.id
  } catch (error) {
    console.error('[exam] intento no guardado', error instanceof Error ? error.message : String(error))
    return NextResponse.json(
      { error: 'No pudimos registrar tu examen.', code: 'write_failed' },
      { status: 500, headers: PRIVATE_HEADERS },
    )
  }

  let certificateCode: string | null = null
  if (passed) {
    // 128 bits aleatorios; el código no es secuencial ni permite enumerar constancias.
    const candidateCode = randomBytes(16).toString('hex').toUpperCase()
    try {
      await db.insert(certificates).values({ userId: user.id, code: candidateCode, examAttemptId: attemptId })
      certificateCode = candidateCode
    } catch (error) {
      console.error('[exam] constancia no emitida', error instanceof Error ? error.message : String(error))
    }
  }

  return NextResponse.json(
    { score, passed, correct, total: EXAM_QUESTIONS.length, certificateCode },
    { headers: PRIVATE_HEADERS },
  )
}
