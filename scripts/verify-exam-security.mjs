import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const [route, schema, verificationRoute] = await Promise.all([
  readFile(new URL('../app/api/exam/route.ts', import.meta.url), 'utf8'),
  readFile(new URL('../lib/db/schema.ts', import.meta.url), 'utf8'),
  readFile(new URL('../app/api/certificates/verify/route.ts', import.meta.url), 'utf8'),
])

const authOffset = route.indexOf('getRequestUser(request)')
const attemptWriteOffset = route.search(/\.insert\(examAttempts\)/)

const checks = [
  ['exam route authenticates before writing', authOffset >= 0 && attemptWriteOffset > authOffset],
  ['exam route writes attempts with the session user id', route.includes('values({ userId: user.id, score, passed, answers })')],
  ['exam route writes certificates with the session user id', /db\.insert\(certificates\)\.values\(\{\s*userId: user\.id,\s*code: candidateCode,\s*examAttemptId: attemptId\s*\}\)/.test(route)],
  ['exam route never takes an owner from the client', !/body\??\.(?:userId|user_id)|answers\.(?:userId|user_id)/.test(route)],
  ['certificate codes use 128 random bits', route.includes('randomBytes(16)')],
  ['exam route rejects arrays and malformed answers', route.includes('Array.isArray(raw)') && route.includes('Number.isInteger(value)') && route.includes('QUESTION_IDS.has(id)')],
  ['exam route limits streamed request size', route.includes('Content-Length can be absent or untrusted') && route.includes('receivedBytes > 16_384')],
  ['server computes score from private answer key', route.includes('gradeExam(answers)') && route.includes('EXAM_QUESTIONS.length')],
  ['exam attempts table is stored in Neon keyed by user id', schema.includes("pgTable('exam_attempts'") && schema.includes("userId: text('user_id').notNull()")],
  ['certificates table references attempts with unique code', schema.includes("pgTable('certificates'") && schema.includes("code: text('code').notNull().unique()") && schema.includes('references(() => examAttempts.id')],
  ['public verification uses a limited projection', verificationRoute.includes('code: certificates.code') && verificationRoute.includes('score: examAttempts.score') && verificationRoute.includes('leftJoin(examAttempts')],
  ['public verification never exposes owner or answers', !verificationRoute.includes('certificates.userId') && !verificationRoute.includes('answers')],
]

let failures = 0
for (const [label, passed] of checks) {
  console.log((passed ? 'PASS ' : 'FAIL ') + label)
  if (!passed) failures += 1
}

assert.equal(failures, 0, failures + ' exam security contract checks failed')
console.log('Exam security contracts passed: ' + checks.length + '/' + checks.length)
