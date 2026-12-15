// WAV PCM16 mono. Allow for delayed recorder stop and codec padding.
// 10 MiB encodes to <14 MiB, leaving room in a 16 MiB transport frame.
/** @lintignore Used by webview/src/hooks/encode-recording.ts. */
export const VOICE_RATE = 16_000
/** @lintignore Used by webview/src/hooks/useVoiceInput.ts. */
export const VOICE_DURATION_MS = 5 * 60_000
export const MAX_VOICE_BYTES = 10 * 1024 * 1024
/** @lintignore Used by webview/src/hooks/encode-recording.ts. */
export const WAV_HEADER_BYTES = 44
