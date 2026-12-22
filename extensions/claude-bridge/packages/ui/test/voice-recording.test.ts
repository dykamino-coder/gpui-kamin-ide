import { afterEach, expect, it, vi } from 'vitest'
import { encodeRecording } from '../voice-recording'

afterEach(() => vi.unstubAllGlobals())

it('encodes five minutes of mono directly at 16 kHz with no second rendering pass', async () => {
  const samples = new Float32Array(300 * 16000)
  samples.set([-1, 0, 1])
  const close = vi.fn()
  const offline = vi.fn()
  vi.stubGlobal('OfflineAudioContext', offline)
  vi.stubGlobal('AudioContext', class {
    constructor(options: AudioContextOptions) { expect(options.sampleRate).toBe(16000) }
    close = close
    async decodeAudioData() {
      return { duration: 300, sampleRate: 16000, length: samples.length, numberOfChannels: 1, getChannelData: () => samples }
    }
  })
  const bytes = Buffer.from(await encodeRecording(new Blob(['fixture']), new AbortController().signal), 'base64')
  expect(bytes.length).toBe(9600044)
  expect(bytes.readUInt32LE(40)).toBe(9600000)
  expect(bytes.readUInt32LE(24)).toBe(16000)
  expect([...bytes.subarray(44, 50)]).toEqual([0, 128, 0, 0, 255, 127])
  expect(offline).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
})

it('releases the decoder on cancellation without allocating an output buffer', async () => {
  const controller = new AbortController()
  const close = vi.fn()
  vi.stubGlobal('AudioContext', class {
    close = close
    async decodeAudioData() { controller.abort(); return {} }
  })
  await expect(encodeRecording(new Blob(['fixture']), controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(close).toHaveBeenCalledOnce()
})
