import { encodeRecording } from '@kamin/bridge-ui/voice-recording'
import { VOICE_DURATION_MS } from '@kamin/bridge-contracts/voice'
import { useState, useCallback, useRef, useEffect } from 'preact/hooks'
import { useBridge } from './useBridge'
import { captureDraftOwner, draftOperations, startDraftOperation, type DraftOperation } from '../lib/draft-owner'
import { ownErrors } from '../lib/own-errors'
import { escapeRegex } from '@kamin/bridge-contracts/escape-regex'

type VoiceState = 'idle' | 'countdown' | 'recording' | 'processing'

export interface VoiceInputState {
  state: VoiceState
  countdownDigit: number
  visible: boolean
}

export interface VoiceInputHandlers {
  toggle: () => void
  setVisible: (v: boolean) => void
}

function getSupportedMimeType(): string {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
  return types.find(t => MediaRecorder.isTypeSupported(t)) || ''
}

function sanitize(text: string): string {
  const placeholders = [
    'субтитры сделал dimatorzok', 'субтитры создавал dimatorzok',
    'продолжение следует...', 'продолжение следует',
    'звук не обнаружен', 'речь не распознана', 'ничего не распознано',
    'no speech detected', 'speech not recognized',
  ]
  let cleaned = text
  for (const phrase of placeholders) {
    cleaned = cleaned.replace(new RegExp(escapeRegex(phrase), 'gi'), '')
  }
  return cleaned.trim()
}

export function useVoiceInput(): [VoiceInputState, VoiceInputHandlers] {
  const bridge = useBridge()
  const [voiceState, setVoiceState] = useState<VoiceState>('idle')
  const [countdownDigit] = useState(3)
  const [visible, setVisible] = useState(false)

  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const recordingModeRef = useRef<'chromium' | null>(null)
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const maxDurationRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const countdownTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stateRef = useRef<VoiceState>('idle')
  const mounted = useRef(true)
  const operation = useRef<DraftOperation | null>(null)

  function updateState(s: VoiceState): void {
    stateRef.current = s
    if (mounted.current) setVoiceState(s)
  }

  function stopTimer(): void {
    if (timerIntervalRef.current) { clearInterval(timerIntervalRef.current); timerIntervalRef.current = null }
    if (maxDurationRef.current) { clearInterval(maxDurationRef.current); maxDurationRef.current = null }
  }

  function stopRecording(): void {
    const s = stateRef.current
    if (s !== 'recording' && s !== 'countdown') return
    stopTimer()
    if (countdownTimeoutRef.current) { clearTimeout(countdownTimeoutRef.current); countdownTimeoutRef.current = null }
    updateState('processing')

    if (recordingModeRef.current === 'chromium' && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop()
      mediaRecorderRef.current.stream.getTracks().forEach(t => t.stop())
    }
  }

  function startRecording(): void {
    if (stateRef.current !== 'idle') return
    const owner = captureDraftOwner()
    if (!owner) return
    updateState('processing')
    let recording: Promise<Blob> | undefined
    let encoded: string | undefined
    let firstAttempt = true
    operation.current = startDraftOperation(owner, 'Dictation', async (_id, signal, setType) => {
      setType(recording || encoded ? 'transcribing' : 'microphone')
      const initial = firstAttempt
      firstAttempt = false
      let recorder: MediaRecorder | undefined
      const controlsMicrophone = (): boolean => operation.current?.id === _id
      const abort = (): void => {
        if (recorder?.state === 'recording') recorder.stop()
        recorder?.stream.getTracks().forEach(track => track.stop())
        if (controlsMicrophone()) { stopTimer(); updateState('idle') }
      }
      signal.addEventListener('abort', abort, { once: true })
      try {
        signal.throwIfAborted()
        if (!recording && !encoded) {
          if (!initial && !controlsMicrophone()) {
            if (stateRef.current !== 'idle') throw new Error('Microphone is in use. Try again after recording finishes.')
            operation.current = draftOperations.peek().find(op => op.id === _id) ?? null
            updateState('processing')
          }
          recording = (async () => {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
            if (signal.aborted) {
              stream.getTracks().forEach(track => track.stop())
              signal.throwIfAborted()
            }
            try {
              const mimeType = getSupportedMimeType()
              const mr = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 16000 } : {})
              recorder = mr
              recordingModeRef.current = 'chromium'
              const audioChunks: BlobPart[] = []
              let rejectAborted: () => void = () => {}
              const result = new Promise<Blob>((resolve, reject) => {
                mr.ondataavailable = event => audioChunks.push(event.data)
                mr.onerror = () => reject(new Error('Microphone recording failed'))
                rejectAborted = () => reject(signal.reason)
                signal.addEventListener('abort', rejectAborted, { once: true })
                mr.onstop = () => resolve(new Blob(audioChunks, { type: mr.mimeType || 'audio/webm' }))
              })
              mediaRecorderRef.current = mr
              mr.start()
              setType('recording')
              updateState('recording')
              maxDurationRef.current = setTimeout(stopRecording, VOICE_DURATION_MS)
              try { return await result }
              finally {
                signal.removeEventListener('abort', rejectAborted)
                mr.ondataavailable = mr.onerror = mr.onstop = null
              }
            } finally { stream.getTracks().forEach(track => track.stop()) }
          })()
          recording.catch(() => { recording = undefined })
        }
        if (!encoded) {
          const blob = await recording!
          signal.throwIfAborted()
          setType('transcribing')
          encoded = await encodeRecording(blob, signal)
          recording = undefined
        }
        signal.throwIfAborted()
        if (controlsMicrophone()) updateState('processing')
        const result = await ownErrors(bridge).whisperTranscribe(encoded, 'audio/wav')
        signal.throwIfAborted()
        if (result.error) throw new Error(result.error)
        recording = undefined; encoded = undefined
        return { text: sanitize(result.text || '') }
      } finally {
        signal.removeEventListener('abort', abort)
        if (controlsMicrophone()) {
          stopTimer(); mediaRecorderRef.current = null; recordingModeRef.current = null
          operation.current = null
          updateState('idle')
        }
      }
    }, 'microphone')
    const started = operation.current
    void started.done.then(() => {
      // Cancellation can precede task startup while a browser draft is loading.
      if (started.status === 'cancelled' && operation.current === started) {
        stopTimer(); mediaRecorderRef.current = null; recordingModeRef.current = null
        operation.current = null
        updateState('idle')
      }
    })
  }

  // Cleanup on unmount: stop timers, media streams
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      operation.current?.discard()
      if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop()
      stopTimer()
      if (countdownTimeoutRef.current) {
        clearTimeout(countdownTimeoutRef.current)
        countdownTimeoutRef.current = null
      }
      if (mediaRecorderRef.current?.stream) {
        mediaRecorderRef.current.stream.getTracks().forEach(t => t.stop())
      }
    }
  }, [])

  const toggle = useCallback(() => {
    const s = stateRef.current
    if (s === 'processing') return
    if (s === 'recording' || s === 'countdown') {
      stopRecording()
    } else {
      void startRecording()
    }
  }, [])

  return [
    { state: voiceState, countdownDigit, visible },
    { toggle, setVisible },
  ]
}
