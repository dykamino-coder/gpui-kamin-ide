const MAX_LINES = 50
const MAX_CHARS = 8 * 1024
const DEBOUNCE_MS = 5_000
const MIN_INTERVAL_MS = 30_000
const TRUNCATED = '\n[monitor] line truncated'

/** A monitor's output on its way to the chat's model.
 *
 *  It is model input, not a passive log stream: a trailing debounce keeps
 *  continuous heartbeats from ever creating a turn, and a minimum interval
 *  bounds sparse but still chatty output. */
export class MonitorNotifications {
  private lines: string[] = []
  private chars = 0
  private dropped = 0
  private lastSentAt = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private closed = false

  constructor(private readonly send: (text: string) => void) {}

  add(line: string): void {
    if (this.closed) return
    const text = line.length > MAX_CHARS ? line.slice(0, MAX_CHARS - TRUNCATED.length) + TRUNCATED : line
    if (this.lines.length >= MAX_LINES || this.chars + text.length > MAX_CHARS) this.dropped += 1
    else {
      this.lines.push(text)
      this.chars += text.length
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(
      () => this.flush(),
      Math.max(DEBOUNCE_MS, this.lastSentAt + MIN_INTERVAL_MS - Date.now()),
    )
  }

  flush(): void {
    const { lines, dropped } = this
    this.clear()
    if (!lines.length) return
    if (dropped) lines.push(`[monitor] ${dropped} additional output line(s) were coalesced`)
    this.lastSentAt = Date.now()
    try {
      this.send(lines.join('\n'))
    } catch {
      /* the chat may have closed */
    }
  }

  /** Nothing more goes to the model. */
  close(): void {
    this.closed = true
    this.clear()
  }

  private clear(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.lines = []
    this.chars = this.dropped = 0
  }
}
