// Waits for a text to appear in agy's console output.
import { stripVTControlCharacters } from 'node:util'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.antigravity-screen-text')

export class ScreenText {
  private readonly waiters = new Set<{ text: string; tail: string; seen: (found: boolean) => void }>()

  /** The next time agy's screen shows `text` (styles stripped: agy colors parts
   *  of a line), or false after `ms` or once `signal` aborts. */
  next(text: string, ms: number, signal: AbortSignal): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const waiter = {
        text,
        tail: '',
        seen: (found: boolean) => {
          this.waiters.delete(waiter)
          clearTimeout(timer)
          signal.removeEventListener('abort', gone)
          resolve(found)
        },
      }
      const gone = () => waiter.seen(false)
      const timer = setTimeout(gone, ms)
      timer.unref()
      this.waiters.add(waiter)
      if (signal.aborted) gone()
      else signal.addEventListener('abort', gone, { once: true })
    })
  }

  output(data: string): void {
    for (const waiter of [...this.waiters]) {
      const combined = waiter.tail + data
      if (stripVTControlCharacters(combined).includes(waiter.text)) waiter.seen(true)
      else waiter.tail = combined.slice(-2048)
    }
  }
}
