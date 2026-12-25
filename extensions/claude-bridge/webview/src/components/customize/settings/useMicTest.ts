import { useEffect, useRef, useState } from 'preact/hooks'

/** A settings page can stay alive out of sight: a forgotten test ends by itself. */
export const MIC_TEST_MS = 30_000
const BARS = 64

function microphoneError(error: unknown): string {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotFoundError') return 'No microphone is available to this browser. Connect a microphone and try again.'
  if (name === 'NotAllowedError') return 'Allow microphone access in your browser site permissions, then try again.'
  return error instanceof Error ? error.message : 'Microphone unavailable'
}

/** One recording of the microphone with its level bars, the way the chat's
 *  voice input records. It holds the microphone until `toggle`, the time limit
 *  or the end of the page; only the first two deliver what was recorded. */
export function useMicTest(recorded: (audio: Blob) => void, failed: (message: string) => void) {
  const [recording, setRecording] = useState(false)
  const [bars, setBars] = useState<number[]>([])
  const current = useRef<{ stop(): void; release(): void } | null>(null)

  useEffect(() => {
    const leave = (): void => current.current?.release()
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [])

  async function record(): Promise<void> {
    const ends: (() => void)[] = []
    const test = {
      stop: (): void => test.release(),
      release: (): void => {
        if (current.current !== test) return
        current.current = null
        for (const end of ends.splice(0)) end()
        setRecording(false)
        setBars([])
      },
    }
    current.current = test // before the permission question: a second click ends this one
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone access requires a secure browser connection (HTTPS or localhost).')
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const free = (): void => stream.getTracks().forEach(track => track.stop())
      if (current.current !== test) return free()
      ends.push(free, levels(stream, setBars))
      const recorder = new MediaRecorder(stream)
      const chunks: Blob[] = []
      let wanted = false
      recorder.ondataavailable = event => chunks.push(event.data)
      recorder.onstop = () => {
        test.release()
        if (wanted) recorded(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }))
      }
      test.stop = () => {
        wanted = true
        if (recorder.state !== 'inactive') recorder.stop()
      }
      recorder.start()
      const limit = setTimeout(() => test.stop(), MIC_TEST_MS)
      ends.push(() => clearTimeout(limit))
      setRecording(true)
    } catch (error) {
      if (current.current !== test) return
      test.release()
      failed(microphoneError(error))
    }
  }

  return { recording, bars, toggle: () => current.current ? current.current.stop() : void record() }
}

/** Draws the input level until the returned function is called. */
function levels(stream: MediaStream, draw: (bars: number[]) => void): () => void {
  const context = new AudioContext()
  const analyser = context.createAnalyser()
  analyser.fftSize = BARS
  context.createMediaStreamSource(stream).connect(analyser)
  const frequencies = new Uint8Array(analyser.frequencyBinCount)
  let frame = requestAnimationFrame(function tick() {
    analyser.getByteFrequencyData(frequencies)
    draw(Array.from(frequencies, level => 3 + (level / 255) * 17))
    frame = requestAnimationFrame(tick)
  })
  return () => {
    cancelAnimationFrame(frame)
    void context.close().catch(() => { /* it is closed already */ })
  }
}
