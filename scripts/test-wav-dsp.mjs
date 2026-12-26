import assert from 'node:assert/strict'
import test from 'node:test'

import { applyWavOperations, normalizeOperations, parseWav, wavInfo, WavError } from '../lib/audio/wav-dsp.mjs'

function makeWav({ seconds = 0.5, sampleRate = 8000, channels = 1, amplitude = 0.5, frequency = 440 } = {}) {
  const frames = Math.round(seconds * sampleRate)
  const dataSize = frames * channels * 2
  const bytes = new Uint8Array(44 + dataSize)
  const view = new DataView(bytes.buffer)
  bytes.set(Buffer.from('RIFF'), 0)
  view.setUint32(4, 36 + dataSize, true)
  bytes.set(Buffer.from('WAVE'), 8)
  bytes.set(Buffer.from('fmt '), 12)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  bytes.set(Buffer.from('data'), 36)
  view.setUint32(40, dataSize, true)
  for (let frame = 0; frame < frames; frame += 1) {
    const sample = Math.round(amplitude * 32767 * Math.sin((2 * Math.PI * frequency * frame) / sampleRate))
    for (let channel = 0; channel < channels; channel += 1) {
      view.setInt16(44 + (frame * channels + channel) * 2, sample, true)
    }
  }
  return bytes
}

function samplesOf(bytes) {
  const parsed = parseWav(bytes)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = []
  for (let i = 0; i < parsed.frameCount * parsed.format.channels; i += 1) {
    out.push(view.getInt16(parsed.dataOffset + i * 2, true))
  }
  return out
}

function peakOf(bytes) {
  return samplesOf(bytes).reduce((max, value) => Math.max(max, Math.abs(value)), 0)
}

test('parseWav y wavInfo leen cabecera PCM16 sin adivinar', () => {
  const wav = makeWav({ seconds: 0.25, sampleRate: 16000, channels: 1 })
  const info = wavInfo(wav)
  assert.equal(info.sampleRate, 16000)
  assert.equal(info.channels, 1)
  assert.equal(info.bitDepth, 16)
  assert.ok(Math.abs(info.durationSeconds - 0.25) < 0.01)
  assert.equal(info.byteSize, wav.byteLength)
})

test('trim recorta por segundos y conserva un WAV válido', () => {
  const wav = makeWav({ seconds: 0.5 })
  const result = applyWavOperations(wav, [{ type: 'trim', startSeconds: 0.1, endSeconds: 0.3 }])
  assert.ok(Math.abs(result.info.durationSeconds - 0.2) < 0.01)
  assert.equal(result.bytes[0], 'R'.charCodeAt(0))
  assert.equal(result.bytes[8], 'W'.charCodeAt(0))
  assert.ok(result.bytes.byteLength < wav.byteLength)
  const parsed = parseWav(result.bytes)
  assert.ok(Math.abs(parsed.durationSeconds - 0.2) < 0.01)
  assert.equal(Number(new DataView(result.bytes.buffer).getUint32(4, true)), result.bytes.byteLength - 8)
})

test('gain aplica decibelios sobre la amplitud', () => {
  const wav = makeWav({ amplitude: 0.5 })
  const quiet = applyWavOperations(wav, [{ type: 'gain', db: -6 }])
  const ratio = peakOf(quiet.bytes) / peakOf(wav)
  assert.ok(ratio > 0.49 && ratio < 0.51, `ratio esperado ~0.5, recibido ${ratio}`)
})

test('normalize lleva el pico a -1 dBFS sin saturar', () => {
  const wav = makeWav({ amplitude: 0.1 })
  const result = applyWavOperations(wav, [{ type: 'normalize', peakDb: -1 }])
  const target = Math.pow(10, -1 / 20) * 32767
  const peak = peakOf(result.bytes)
  assert.ok(Math.abs(peak - target) <= 2, `pico ${peak} debe quedar cerca de ${target}`)
  assert.ok(peak <= 32767)
})

test('fadeIn y fadeOut atenúan los extremos sin tocar el centro', () => {
  const wav = makeWav({ seconds: 0.5, frequency: 100 })
  const result = applyWavOperations(wav, [
    { type: 'fadeIn', seconds: 0.1 },
    { type: 'fadeOut', seconds: 0.1 },
  ])
  const samples = samplesOf(result.bytes)
  assert.equal(samples[0], 0)
  assert.equal(samples[samples.length - 1], 0)
  const quarter = Math.floor(samples.length / 4)
  const centerPeak = samples
    .slice(quarter, samples.length - quarter)
    .reduce((max, value) => Math.max(max, Math.abs(value)), 0)
  assert.ok(centerPeak > 1000, 'el centro debe conservar señal')
})

test('las operaciones se aplican en orden y en estéreo por canal', () => {
  const wav = makeWav({ seconds: 0.5, channels: 2 })
  const result = applyWavOperations(wav, [
    { type: 'trim', startSeconds: 0.05, endSeconds: 0.45 },
    { type: 'gain', db: -6 },
  ])
  assert.equal(result.info.channels, 2)
  assert.ok(Math.abs(result.info.durationSeconds - 0.4) < 0.01)
  assert.equal(result.applied.length, 2)
  assert.equal(result.applied[0].type, 'trim')
  assert.equal(result.applied[1].type, 'gain')
})

test('normalizeOperations rechaza operaciones inválidas o vacías', () => {
  assert.throws(() => normalizeOperations([]), WavError)
  assert.throws(() => normalizeOperations(Array.from({ length: 9 }, () => ({ type: 'gain', db: -1 }))), WavError)
  assert.throws(() => normalizeOperations([{ type: 'reverb' }]), WavError)
  assert.throws(() => normalizeOperations([{ type: 'gain', db: 60 }]), WavError)
  assert.throws(() => normalizeOperations([{ type: 'trim', startSeconds: 0 }]), WavError)
  assert.throws(() => normalizeOperations([{ type: 'trim', startSeconds: 0.4, endSeconds: 0.2 }]), WavError)
  assert.throws(() => normalizeOperations([{ type: 'fadeIn', seconds: 0 }]), WavError)
})

test('applyWavOperations rechaza audio no WAV, comprimido o con recorte demasiado corto', () => {
  assert.throws(() => applyWavOperations(new Uint8Array(64), [{ type: 'gain', db: -1 }]), (error) => error instanceof WavError && error.code === 'invalid_audio')
  const mp3Like = new Uint8Array(256)
  mp3Like.set(Buffer.from('ID3'), 0)
  assert.throws(() => applyWavOperations(mp3Like, [{ type: 'gain', db: -1 }]), WavError)
  const wav = makeWav({ seconds: 0.5 })
  assert.throws(
    () => applyWavOperations(wav, [{ type: 'trim', startSeconds: 0.1, endSeconds: 0.12 }]),
    (error) => error instanceof WavError && error.code === 'invalid_operations',
  )
})
