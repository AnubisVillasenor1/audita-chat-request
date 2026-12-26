export type WavOperation =
  | { type: 'trim'; startSeconds: number; endSeconds?: number }
  | { type: 'gain'; db: number }
  | { type: 'normalize'; peakDb?: number }
  | { type: 'fadeIn'; seconds: number }
  | { type: 'fadeOut'; seconds: number }

export interface WavInfo {
  sampleRate: number
  channels: number
  bitDepth: number
  durationSeconds: number
  byteSize: number
}

export type WavErrorCode = 'invalid_audio' | 'unsupported_format' | 'invalid_operations' | 'too_large'

export class WavError extends Error {
  code: WavErrorCode
  constructor(code: WavErrorCode, message: string)
}

export const WAV_DSP_LIMITS: Readonly<{ maxOperations: number; maxFileBytes: number }>

export function parseWav(bytes: Uint8Array): {
  format: {
    audioFormat: number
    channels: number
    sampleRate: number
    byteRate: number
    blockAlign: number
    bitsPerSample: number
  }
  dataOffset: number
  dataSize: number
  frameCount: number
  durationSeconds: number
}

export function wavInfo(bytes: Uint8Array): WavInfo

export function normalizeOperations(raw: unknown): WavOperation[]

export function applyWavOperations(
  bytes: Uint8Array,
  rawOperations: unknown,
): {
  bytes: Uint8Array
  info: WavInfo
  applied: Array<Record<string, unknown>>
}
