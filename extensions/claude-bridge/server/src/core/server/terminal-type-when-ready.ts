// Types a TUI command into a console once the CLI shows its input prompt
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.server.terminal-type-when-ready')
// (EngineTerminalLaunch.typeWhenReady). The prompt is matched on the visible
// text: TUIs draw it with colours and cursor moves instead of spaces, so every
// escape sequence and all whitespace are removed before comparing.

/** CSI, OSC (to BEL or ST), DCS/SOS/PM/APC strings (to ST), charset selection,
 *  other two-byte escapes, C0 controls. */
const CONTROL =
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[PX^_][\s\S]*?\x1b\\|\x1b[()*+][0-~]|\x1b[ -~]|[\x00-\x1f\x7f]/g
/** An escape sequence still open at the end of the output seen so far. */
const OPEN_TAIL = /\x1b(?:\[[0-?]*[ -/]*|[\]PX^_](?:(?!\x07|\x1b\\)[\s\S])*|[()*+])?$/

export function visibleText(output: string): string {
  return output.replace(OPEN_TAIL, '').replace(CONTROL, '').replace(/\s+/g, '')
}

export interface TypeWhenReadyOptions {
  ready: string
  text: string
  write(data: string): void
  /** Shown in the console when the command could not be typed. */
  hint(message: string): void
  /** How long the engine's CLI may take to show its prompt (from its launch record). */
  timeoutMs: number
  /** The pause before the text, and between the text and Enter. */
  delayMs?: number
}

export interface TypeWhenReady {
  output(data: string): void
  /** The user typed first (keyboard or paste, not a terminal's automatic
   *  reply): the command is theirs to type, and a typed text gets no Enter. */
  userInput(): void
  dispose(): void
}

export function typeWhenReady(options: TypeWhenReadyOptions): TypeWhenReady {
  const { ready, text, write, hint, timeoutMs, delayMs = 300 } = options
  const target = ready.replace(/\s+/g, '')
  let seen = ''
  let state: 'waiting' | 'typing' | 'done' = 'waiting'
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const later = (fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      fn()
    }, ms)
    timers.add(timer)
  }
  const stop = () => {
    state = 'done'
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    seen = ''
  }
  const fail = () => {
    stop()
    hint(`Type ${text}`)
  }
  const send = (data: string) => {
    try {
      write(data)
      return true
    } catch {
      // The CLI exited between the prompt and the write.
      fail()
      return false
    }
  }
  later(() => {
    if (state === 'waiting') fail()
  }, timeoutMs)
  return {
    output(data) {
      if (state !== 'waiting') return
      seen = (seen + data).slice(-8000)
      if (!visibleText(seen).includes(target)) return
      state = 'typing'
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      // Text and Enter apart: a TUI may read a pasted "text\r" as one chunk.
      later(() => {
        if (state === 'typing' && send(text))
          later(() => {
            if (state === 'typing' && send('\r')) stop()
          }, delayMs)
      }, delayMs)
    },
    userInput() {
      if (state !== 'done') stop()
    },
    dispose: stop,
  }
}
