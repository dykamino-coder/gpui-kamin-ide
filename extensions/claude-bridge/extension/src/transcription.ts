import { MAX_VOICE_BYTES } from '@kamin/bridge-contracts/voice'
import { responseText } from '@kamin/bridge-client/host'
import { isBase64 } from '@kamin/bridge-host/base64'

/** Shared host adapter for the existing browser MediaRecorder/Whisper flow. */
export async function transcribeAudio(config: { whisperUrl?: string; whisperToken?: string; whisperModel?: string },
  base64: string, mimeType: string): Promise<{ text?: string; error?: string }> {
  try {
    if (!config.whisperUrl) return { error: 'Configure a Whisper API URL in settings' }
    const url = new URL(config.whisperUrl)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid transcription URL')
    const extensions: Record<string, string> = { 'audio/wav': 'wav', 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3' }
    const mime = String(mimeType).split(';')[0].trim().toLowerCase()
    if (!Object.prototype.hasOwnProperty.call(extensions, mime)) throw new Error('Unsupported audio format')
    const limit = mime === 'audio/wav' ? MAX_VOICE_BYTES : 8 * 1024 * 1024
    if (!isBase64(base64, Math.ceil(limit / 3) * 4) || !base64.length) return { error: 'Invalid or oversized audio' }
    const bytes = Buffer.from(base64, 'base64')
    if (bytes.length > limit) return { error: 'Oversized audio' }
    const body = new FormData()
    body.append('file', new Blob([bytes], { type: mime }), `recording.${extensions[mime]}`)
    body.append('model', config.whisperModel || 'whisper-1')
    const response = await fetch(url, { method: 'POST', body, redirect: 'error',
      headers: config.whisperToken ? { Authorization: `Bearer ${config.whisperToken}` } : undefined,
      signal: AbortSignal.timeout(120_000) })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return { error: `Transcription failed (HTTP ${response.status})` }
    }
    const result = JSON.parse(await responseText(response, 1024 * 1024)) as { text?: unknown }
    if (typeof result.text !== 'string') throw new Error('Transcription returned no text')
    return { text: result.text }
  } catch {
    // Upstream error bodies and fetch URLs may contain credentials; keep them private.
    return { error: 'Could not transcribe audio; check endpoint, format and connectivity' }
  }
}
