import { MAX_VOICE_BYTES, VOICE_RATE, WAV_HEADER_BYTES } from '../../../extension/src/shared/voice'
import { encodeBase64 } from '../utils/base64'

/** Decode directly at the wire rate. Only a multichannel recording or a
 * decoder that ignored sampleRate needs a second audio buffer. */
export async function encodeRecording(blob: Blob, signal: AbortSignal): Promise<string> {
  const bytes = await blob.arrayBuffer()
  signal.throwIfAborted()
  let ctx: AudioContext
  try { ctx = new AudioContext({ sampleRate: VOICE_RATE }) }
  catch { ctx = new AudioContext() }
  let decoded: AudioBuffer
  try { decoded = await ctx.decodeAudioData(bytes) }
  finally { await ctx.close() }
  signal.throwIfAborted()
  const targetLength = Math.round(decoded.duration * VOICE_RATE)
  if (targetLength < 1 || targetLength * 2 + WAV_HEADER_BYTES > MAX_VOICE_BYTES) {
    throw new Error('Recording is empty or too long')
  }
  let resampled = decoded
  if (decoded.numberOfChannels !== 1 || decoded.sampleRate !== VOICE_RATE) {
    const offline = new OfflineAudioContext(1, targetLength, VOICE_RATE)
    const source = offline.createBufferSource()
    source.buffer = decoded
    source.connect(offline.destination)
    source.start(0)
    resampled = await offline.startRendering()
    signal.throwIfAborted()
  }
  // Encode to WAV
  const length = resampled.length
  const sampleRate = resampled.sampleRate
  const bytesPerSample = 2
  const blockAlign = bytesPerSample
  const byteRate = sampleRate * blockAlign
  const dataSize = length * blockAlign
  const ab = new ArrayBuffer(WAV_HEADER_BYTES + dataSize)
  const v = new DataView(ab)
  const w = (off: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)) }
  w(0, 'RIFF'); v.setUint32(4, ab.byteLength - 8, true); w(8, 'WAVE')
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true)
  v.setUint16(22, 1, true); v.setUint32(24, sampleRate, true)
  v.setUint32(28, byteRate, true); v.setUint16(32, blockAlign, true)
  v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, dataSize, true)
  let off = WAV_HEADER_BYTES
  const ch = resampled.getChannelData(0)
  for (let i = 0; i < length; i++) {
    const val = Math.max(-1, Math.min(1, ch[i]))
    v.setInt16(off, val < 0 ? val * 0x8000 : val * 0x7FFF, true)
    off += 2
  }
  return encodeBase64(new Uint8Array(ab))
}
