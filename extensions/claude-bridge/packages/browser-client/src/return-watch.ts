// Brings an open page back soon after its host. The pause between attempts to
// connect doubles up to half a minute, so a page could wait that long for a host
// that answers again. While the person looks at the page, it asks the host with
// one small request every few seconds, and connects once the host answers after
// it did not. The attempts to connect go on as before, for a page nobody sees too.
import type { ConnectionState } from './socket'
import { within } from '@kamin/bridge-contracts/within'

/** Every pause is drawn from half of it to all of it: the pages of one host that
 *  went away do not ask, and do not come back, in step. */
const ASK_EVERY_MS = 3_000
/** The person came back to the page, or the network did. */
const SOON_MS = 300
const NETWORK = ['online', 'offline'] as const
/** No answer by then is one. A request on a dead network can hang for minutes. */
const ANSWER_MS = 6_000

export interface ReturnWatchOptions {
  /** One small request: whether the host would take a connection now. */
  answers(): Promise<boolean>
  /** Tries to connect now; does nothing while a socket is opening or works. */
  connect(): void
  /** Asks on the open connection whether the host still answers. */
  check?(): void
  /** Whether the host answers while it takes no connection. */
  refuses?(now: boolean): void
  /** In [0, 1); tests pin it. */
  random?: () => number
}

export interface ReturnWatch {
  /** Every state of the connection. */
  state(next: ConnectionState): void
  /** The open connection carries nothing (true), or does again (false). */
  silent(now: boolean): void
  dispose(): void
}

/** Only for a page: without a document nothing is watched. */
export function watchReturn({ answers, connect, check, refuses, random = () => Math.random() }: ReturnWatchOptions): ReturnWatch {
  const page = typeof document === 'undefined' ? undefined : document
  let away = false
  /** What the host said last. A host that answers and does not take the
   *  connection gets no more attempts from here than without it. */
  let answered = true
  let opening = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let round = 0

  const pause = () => ASK_EVERY_MS * (1 - random() / 2)
  function plan(delay: number): void {
    clearTimeout(timer)
    timer = setTimeout(() => { void ask() }, delay)
  }
  async function ask(): Promise<void> {
    if (page?.visibilityState === 'hidden') return // It is asked again when the page is shown.
    const own = ++round
    const now = await within(answers().catch(() => false), ANSWER_MS, false)
    if (!away || own !== round) return
    refuses?.(now)
    const back = now && !answered
    // A socket that began to open before can still hang: it gets its own answer.
    answered = now && !(back && opening)
    plan(pause())
    if (back) connect()
  }
  function soon(): void {
    if (!away || page?.visibilityState === 'hidden') return
    answered = false
    round++
    plan(SOON_MS * random())
  }
  function end(): void {
    if (away) refuses?.(false)
    away = false
    round++
    clearTimeout(timer)
  }

  function changed(): void {
    if (page?.visibilityState === 'hidden') return
    if (away) soon()
    else check?.() // The computer slept, or the network has changed.
  }

  page?.addEventListener('visibilitychange', changed)
  if (page) for (const name of NETWORK) globalThis.addEventListener?.(name, changed)
  return {
    state(next) {
      opening = next === 'connecting'
      if (opening) return
      if (next !== 'offline') return end()
      if (away || !page) return
      away = true
      answered = true
      void ask() // Its first retry is due before the host is asked again.
    },
    silent(now) {
      if (!now) return end()
      if (away || !page) return
      away = true
      answered = false // One answer is enough: this connection has none.
      void ask()
    },
    dispose() {
      end()
      page?.removeEventListener('visibilitychange', changed)
      if (page) for (const name of NETWORK) globalThis.removeEventListener?.(name, changed)
    },
  }
}
