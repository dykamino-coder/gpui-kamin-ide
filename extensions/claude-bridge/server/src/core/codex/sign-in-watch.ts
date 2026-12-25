// The sign-in in auth.json while interactive Codex CLIs are open on the home:
// one of them can sign in to another account, or out.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.codex.sign-in-watch')

/** Which sign-in auth.json holds — the auth mode, the ChatGPT account id and a
 *  short digest of an API key, never a token or the key — to tell whether a
 *  terminal session changed the account. codex does not reread an API key
 *  from disk (login/src/auth/manager.rs), so a new key needs a new app-server. */
export function codexAuthIdentity(home: string): string {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8')) as {
      auth_mode?: unknown
      OPENAI_API_KEY?: unknown
      tokens?: { account_id?: unknown } | null
    }
    const key =
      typeof auth.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY
        ? createHash('sha256').update(auth.OPENAI_API_KEY).digest('hex').slice(0, 16)
        : null
    return JSON.stringify([auth.auth_mode ?? null, key, auth.tokens?.account_id ?? null])
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'signed-out' : 'unreadable'
  }
}

export class SignInWatch {
  /** Interactive Codex CLIs open on this home. */
  private consoles = 0
  /** The sign-in the app-server for new threads was started on (while a console is open). */
  private identity: string | undefined
  /** The last console closed: stop watching once the file reads whole. A read
   *  mid-write would otherwise end the watch on a sign-in not yet seen. */
  private stopWhenRead = false
  private recheck?: NodeJS.Timeout
  private readonly file: string

  constructor(
    private readonly home: string,
    /** Another sign-in than the app-server for new threads was started on. */
    private readonly replaced: (identity: string) => void,
    /** It was seen while nobody waits for it. */
    private readonly refresh: () => void,
    private readonly intervalMs = 1_000,
  ) {
    this.file = path.join(home, 'auth.json')
  }

  get consoleOpen(): boolean {
    return this.consoles > 0
  }

  /** A console opens; the returned function tells that it closed. */
  open(): () => void {
    if (this.consoles++ === 0) {
      // Still watching for the read a closed console was left without.
      if (this.stopWhenRead) this.stopWhenRead = false
      else {
        this.identity = codexAuthIdentity(this.home)
        fs.watchFile(this.file, { interval: this.intervalMs }, this.onFile)
      }
    }
    return () => {
      const identity = codexAuthIdentity(this.home)
      this.changedTo(identity)
      if (--this.consoles > 0) return
      this.stop(identity)
      // A same-size rewrite can finish before watchFile takes its first stat.
      // Recheck once even if there is no filesystem notification.
      if (!this.stopWhenRead) return
      clearTimeout(this.recheck)
      this.recheck = setTimeout(this.onFile, this.intervalMs)
      this.recheck.unref()
    }
  }

  close(): void {
    clearTimeout(this.recheck)
    fs.unwatchFile(this.file, this.onFile)
  }

  private stop(identity: string): void {
    this.stopWhenRead = identity === 'unreadable'
    if (this.stopWhenRead) return
    this.close()
    this.identity = undefined
  }

  private readonly onFile = (): void => {
    const identity = codexAuthIdentity(this.home)
    const changed = this.changedTo(identity)
    if (this.stopWhenRead && !this.consoleOpen) this.stop(identity)
    if (changed) this.refresh()
  }

  private changedTo(now: string): boolean {
    // Unreadable: codex is rewriting the file, the next check reads it whole.
    if (this.identity === undefined || now === this.identity || now === 'unreadable') return false
    // Opened while the file was being rewritten: the first whole read is the
    // sign-in the console started with, not a change.
    const first = this.identity === 'unreadable'
    this.identity = now
    if (!first) this.replaced(now)
    return !first
  }
}
