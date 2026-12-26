/**
 * Procesamiento DSP real sobre WAV PCM de 16 bits, sin dependencias.
 *
 * Cubre las operaciones que el estudio ofrece como edición de versiones:
 * recorte, ganancia, normalización de pico y fundidos. No decodifica MP3/OGG;
 * esos formatos se rechazan con un motivo explícito en lugar de corromperse.
 *
 * Vive en `.mjs` para probarlo con `node --test` sin transpilador, igual que
 * `callback-signature-core.mjs` y `rate-limit-engine.mjs`.
 */

const MAX_OPERATIONS = 8
const MAX_FILE_BYTES = 25 * 1024 * 1024

export class WavError extends Error {
  /** @param {'invalid_audio'|'unsupported_format'|'invalid_operations'|'too_large'} code @param {string} message */
  constructor(code, message) {
    super(message)
    this.name = 'WavError'
    this.code = code
  }
}

function ascii(bytes, start, length) {
  return String.fromCharCode(...bytes.subarray(start, start + length))
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Lee cabecera y datos PCM16 de un WAV RIFF.
 * @param {Uint8Array} bytes
 */
export function parseWav(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 44) {
    throw new WavError('invalid_audio', 'El archivo no es un WAV válido.')
  }
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new WavError('too_large', 'El WAV supera el límite de 25 MB para edición.')
  }
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
    throw new WavError('invalid_audio', 'El archivo no es un WAV RIFF.')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 12
  let format = null
  let dataOffset = -1
  let dataSize = 0

  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(bytes, offset, 4)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.byteLength) {
      format = {
        audioFormat: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        byteRate: view.getUint32(body + 8, true),
        blockAlign: view.getUint16(body + 12, true),
        bitsPerSample: view.getUint16(body + 14, true),
      }
    } else if (id === 'data') {
      dataOffset = body
      dataSize = Math.min(size, bytes.byteLength - body)
      break
    }
    offset = body + size + (size % 2)
  }

  if (!format || dataOffset < 0) {
    throw new WavError('invalid_audio', 'Al WAV le falta el bloque fmt o data.')
  }
  if (format.audioFormat !== 1) {
    throw new WavError('unsupported_format', 'Sólo se admite WAV PCM sin compresión.')
  }
  if (format.bitsPerSample !== 16) {
    throw new WavError('unsupported_format', 'Sólo se admite WAV PCM de 16 bits.')
  }
  if (format.channels < 1 || format.channels > 8 || format.sampleRate < 8000 || format.sampleRate > 192000) {
    throw new WavError('unsupported_format', 'Canales o frecuencia de muestreo fuera del rango admitido.')
  }
  if (format.blockAlign !== format.channels * 2) {
    throw new WavError('invalid_audio', 'El alineamiento de bloque del WAV no coincide con PCM16.')
  }
  if (dataSize < format.blockAlign || dataSize % format.blockAlign !== 0) {
    throw new WavError('invalid_audio', 'El bloque de datos del WAV está vacío o desalineado.')
  }

  const frameCount = dataSize / format.blockAlign
  return {
    format,
    dataOffset,
    dataSize,
    frameCount,
    durationSeconds: frameCount / format.sampleRate,
  }
}

/** @param {Uint8Array} bytes */
export function wavInfo(bytes) {
  const parsed = parseWav(bytes)
  return {
    sampleRate: parsed.format.sampleRate,
    channels: parsed.format.channels,
    bitDepth: parsed.format.bitsPerSample,
    durationSeconds: Math.round(parsed.durationSeconds * 100) / 100,
    byteSize: bytes.byteLength,
  }
}

/**
 * Valida y normaliza la lista de operaciones que llega del cliente.
 * @param {unknown} raw
 */
export function normalizeOperations(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_OPERATIONS) {
    throw new WavError('invalid_operations', `Envía entre 1 y ${MAX_OPERATIONS} operaciones de edición.`)
  }
  return raw.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new WavError('invalid_operations', 'Cada operación debe ser un objeto.')
    }
    const op = /** @type {Record<string, unknown>} */ (item)
    switch (op.type) {
      case 'trim': {
        const start = op.startSeconds
        const end = op.endSeconds
        if (!finite(start) || /** @type {number} */ (start) < 0 || /** @type {number} */ (start) > 3600) {
          throw new WavError('invalid_operations', 'trim.startSeconds debe estar entre 0 y 3600.')
        }
        if (end !== undefined && end !== null && (!finite(end) || /** @type {number} */ (end) <= /** @type {number} */ (start))) {
          throw new WavError('invalid_operations', 'trim.endSeconds debe ser mayor que startSeconds.')
        }
        if (/** @type {number} */ (start) === 0 && (end === undefined || end === null)) {
          throw new WavError('invalid_operations', 'trim no tendría efecto: indica un inicio mayor que 0 o un final.')
        }
        return end === undefined || end === null
          ? { type: 'trim', startSeconds: /** @type {number} */ (start) }
          : { type: 'trim', startSeconds: /** @type {number} */ (start), endSeconds: /** @type {number} */ (end) }
      }
      case 'gain': {
        if (!finite(op.db) || /** @type {number} */ (op.db) < -36 || /** @type {number} */ (op.db) > 24) {
          throw new WavError('invalid_operations', 'gain.db debe estar entre -36 y 24 dB.')
        }
        return { type: 'gain', db: /** @type {number} */ (op.db) }
      }
      case 'normalize': {
        const peakDb = op.peakDb ?? -1
        if (!finite(peakDb) || /** @type {number} */ (peakDb) < -12 || /** @type {number} */ (peakDb) > 0) {
          throw new WavError('invalid_operations', 'normalize.peakDb debe estar entre -12 y 0 dB.')
        }
        return { type: 'normalize', peakDb: /** @type {number} */ (peakDb) }
      }
      case 'fadeIn':
      case 'fadeOut': {
        if (!finite(op.seconds) || /** @type {number} */ (op.seconds) <= 0 || /** @type {number} */ (op.seconds) > 30) {
          throw new WavError('invalid_operations', `${op.type}.seconds debe estar entre 0 y 30 s.`)
        }
        return { type: op.type, seconds: /** @type {number} */ (op.seconds) }
      }
      default:
        throw new WavError('invalid_operations', `Operación no soportada: ${String(op.type)}.`)
    }
  })
}

function writeWavHeader(view, dataSize, channels, sampleRate) {
  view.setUint32(0, 0x46464952, true) // RIFF
  view.setUint32(4, 36 + dataSize, true)
  view.setUint32(8, 0x45564157, true) // WAVE
  view.setUint32(12, 0x20746d66, true) // 'fmt '
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  view.setUint32(36, 0x61746164, true) // data
  view.setUint32(40, dataSize, true)
}

function clampInt16(value) {
  if (value > 32767) return 32767
  if (value < -32768) return -32768
  return Math.round(value)
}

/**
 * Aplica las operaciones en orden y devuelve un WAV PCM16 nuevo.
 * @param {Uint8Array} bytes
 * @param {unknown} rawOperations
 */
export function applyWavOperations(bytes, rawOperations) {
  const parsed = parseWav(bytes)
  const operations = normalizeOperations(rawOperations)
  const { channels, sampleRate } = parsed.format
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  const frameCount = parsed.frameCount
  const samples = new Int16Array(frameCount * channels)
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = view.getInt16(parsed.dataOffset + i * 2, true)
  }

  let frames = frameCount
  const applied = []

  for (const op of operations) {
    if (op.type === 'trim') {
      const startFrame = Math.min(frames - 1, Math.max(0, Math.round(op.startSeconds * sampleRate)))
      const endFrame = op.endSeconds === undefined ? frames : Math.min(frames, Math.round(op.endSeconds * sampleRate))
      if (endFrame - startFrame < Math.max(1, Math.round(sampleRate * 0.05))) {
        throw new WavError('invalid_operations', 'El recorte deja menos de 50 ms de audio.')
      }
      const kept = samples.subarray(startFrame * channels, endFrame * channels)
      samples.set(kept, 0)
      frames = endFrame - startFrame
      applied.push({ type: 'trim', startSeconds: startFrame / sampleRate, endSeconds: endFrame / sampleRate })
      continue
    }
    const total = frames * channels
    if (op.type === 'gain') {
      const factor = Math.pow(10, op.db / 20)
      for (let i = 0; i < total; i += 1) samples[i] = clampInt16(samples[i] * factor)
      applied.push({ type: 'gain', db: op.db })
    } else if (op.type === 'normalize') {
      let peak = 0
      for (let i = 0; i < total; i += 1) {
        const magnitude = Math.abs(samples[i])
        if (magnitude > peak) peak = magnitude
      }
      if (peak > 0) {
        const target = Math.pow(10, op.peakDb / 20) * 32767
        const factor = Math.min(target / peak, 32)
        for (let i = 0; i < total; i += 1) samples[i] = clampInt16(samples[i] * factor)
      }
      applied.push({ type: 'normalize', peakDb: op.peakDb })
    } else if (op.type === 'fadeIn' || op.type === 'fadeOut') {
      const fadeFrames = Math.min(frames, Math.max(1, Math.round(op.seconds * sampleRate)))
      for (let frame = 0; frame < fadeFrames; frame += 1) {
        // `frame` se cuenta desde el extremo que se atenúa: 0 es el primer
        // sample en fadeIn y el último en fadeOut.
        const factor = frame / fadeFrames
        for (let channel = 0; channel < channels; channel += 1) {
          const index = (op.type === 'fadeIn' ? frame : frames - 1 - frame) * channels + channel
          samples[index] = clampInt16(samples[index] * factor)
        }
      }
      applied.push({ type: op.type, seconds: fadeFrames / sampleRate })
    }
  }

  const dataSize = frames * channels * 2
  const out = new Uint8Array(44 + dataSize)
  const outView = new DataView(out.buffer)
  writeWavHeader(outView, dataSize, channels, sampleRate)
  for (let i = 0; i < frames * channels; i += 1) {
    outView.setInt16(44 + i * 2, samples[i], true)
  }

  return {
    bytes: out,
    info: {
      sampleRate,
      channels,
      bitDepth: 16,
      durationSeconds: Math.round((frames / sampleRate) * 100) / 100,
      byteSize: out.byteLength,
    },
    applied,
  }
}

export const WAV_DSP_LIMITS = Object.freeze({ maxOperations: MAX_OPERATIONS, maxFileBytes: MAX_FILE_BYTES })
