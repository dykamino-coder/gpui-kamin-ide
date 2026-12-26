import type { TerminalCursor } from './terminal-frame'
import type { TerminalInputScreen } from './terminal-input-screen'

export type FrameComplete = (lines: readonly string[], cursor: TerminalCursor) => boolean

/** Whether the screen shows a finished frame or one still being repainted.
 * A clear is not a screen with nothing on it: the following paint may arrive
 * in any number of OS packets, and only its end (the CLI's footer or cursor
 * restore, or a complete frame by the driver's own test) commits it. Work per
 * chunk is the chunk plus a short tail, never the screen or its history. */
export class PaintBoundary {
  private tail = ''
  private repainting = false
  /** The last chunk ended a frame by the driver's own complete-frame test. */
  complete = false

  constructor(
    private readonly frameEnd: string | RegExp,
    private readonly frameComplete?: FrameComplete,
  ) {}

  /** After the screen parsed `data`: true while the frame shown is settled. */
  next(data: string, lines: readonly string[], cursor: TerminalCursor): boolean {
    this.tail += data
    let clear = -1
    for (const match of this.tail.matchAll(/\x1b\[(?:2J|H|1;1H)/g)) clear = match.index + match[0].length
    if (clear >= 0) {
      this.tail = this.tail.slice(clear)
      this.repainting = true
    }
    this.complete = !!this.frameComplete?.(lines, cursor)
    const ended = this.frameComplete
      ? this.complete
      : typeof this.frameEnd === 'string'
        ? this.tail.includes(this.frameEnd)
        : this.frameEnd.test(this.tail)
    if (ended) {
      this.repainting = false
      this.tail = ''
    }
    this.tail = this.tail.slice(-256)
    return !this.repainting
  }
}

/** A driver that reads every finished frame (a mode shown in the footer). It
 * listens for as long as the driver lives: reading frames is its purpose. */
export function observeFrames(
  screen: TerminalInputScreen,
  frameEnd: string | RegExp,
  frameComplete: FrameComplete | undefined,
  observe: (lines: readonly string[]) => void,
): () => void {
  const paint = new PaintBoundary(frameEnd, frameComplete)
  return screen.onWrite((data) => {
    if (!paint.next(data, screen.lines, screen.cursor)) return
    if (!frameComplete || paint.complete) observe(screen.lines)
  })
}
