// How every wait of a BridgeSession ends: once, with a value or a
// SessionError that names why (closed, timeout, aborted, refused, returned,
// changed), and with its listeners and timer gone. close() ends every wait
// still open, so a program that awaits the session never hangs past it.
import type { SessionRefusal } from './session-types.js'
import { Channel, type Unsubscribe } from './util.js'

export type SessionErrorCode =
  /** close() ended the session first. */
  | 'closed'
  /** Nothing came within the wait's deadline. */
  | 'timeout'
  /** The caller's AbortSignal fired. */
  | 'aborted'
  /** The server refused the session in a way a retry repeats (`refusal` says which). */
  | 'refused'
  /** The message came back without reaching the engine (its row says why). */
  | 'returned'
  /** The session left the conversation the wait belonged to. */
  | 'changed'
  /** The request could not go: no open session socket, or the identity is on hold. */
  | 'unsent'
  /** The server's answer does not have the protocol's shape (a history page whose records are not a list). */
  | 'invalid'

export class SessionError extends Error {
  override readonly name = 'SessionError'
  constructor(
    readonly code: SessionErrorCode,
    message: string,
    readonly refusal?: SessionRefusal,
  ) {
    super(message)
  }
}

/** The caller's cancel: any AbortSignal. */
export type WaitSignal = AbortController['signal']

export interface WaitOptions {
  timeoutMs?: number
  signal?: WaitSignal
}

/** The end of a session's life: waits fail with `closed` when it comes. */
export class Lifetime {
  private over: string | null = null
  private readonly ends = new Channel<string>()
  get ended(): boolean {
    return this.over !== null
  }
  onEnd(listener: (reason: string) => void): Unsubscribe {
    return this.ends.on(listener)
  }
  end(reason: string): void {
    if (this.over !== null) return
    this.over = reason
    this.ends.emit(reason)
  }
  reason(): string {
    return this.over ?? ''
  }
}

/** One wait: `start` subscribes and returns its cleanup; it settles with
 *  `resolve` or `fail`, after `timeoutMs`, on the caller's signal, or when the
 *  session ends, whichever comes first. */
export function wait<T>(
  what: string,
  life: Lifetime,
  options: WaitOptions,
  defaultTimeoutMs: number,
  start: (resolve: (value: T) => void, fail: (error: SessionError) => void) => () => void,
  withdraw?: (error: SessionError) => void,
): Promise<T> {
  if (life.ended) return Promise.reject(new SessionError('closed', life.reason()))
  if (options.signal?.aborted) return Promise.reject(new SessionError('aborted', `The wait for ${what} was cancelled`))
  return new Promise<T>((resolve, reject) => {
    let done = false
    const cleanups: Array<() => void> = []
    const finish = (settle: () => void): void => {
      if (done) return
      done = true
      for (const cleanup of cleanups.splice(0)) cleanup()
      settle()
    }
    const fail = (error: SessionError): void => finish(() => {
      reject(error)
      if (error.code === 'aborted' || error.code === 'timeout') withdraw?.(error)
    })
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs
    const timer = setTimeout(() => fail(new SessionError('timeout', `No ${what} within ${timeoutMs} ms`)), timeoutMs)
    cleanups.push(() => clearTimeout(timer))
    const abort = () => fail(new SessionError('aborted', `The wait for ${what} was cancelled`))
    options.signal?.addEventListener('abort', abort, { once: true })
    cleanups.push(() => options.signal?.removeEventListener('abort', abort))
    cleanups.push(life.onEnd((reason) => fail(new SessionError('closed', reason))))
    const stop = start((value) => finish(() => resolve(value)), fail)
    if (done) stop()
    else cleanups.push(stop)
  })
}
