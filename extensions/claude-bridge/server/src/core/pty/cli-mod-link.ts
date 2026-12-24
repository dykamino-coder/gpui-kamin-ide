// Bridge's delivery connection to the Claude CLI, as the chat and the server
// journal see it. The CLI's terminal gets none of it: text written over the
// CLI's own screen spoils it. A pause that ends soon is only journalled; one
// that lasts is a single state in the chat, removed when the CLI answers.
import fs from 'node:fs'
import type { PtySession } from '../types/pty'
import { lifecycleLog } from '../logging/lifecycle'
import type { LifecycleEvent } from '../logging/lifecycle-events'
import type { LifecycleFields } from '../logging/lifecycle-fields'
import { registeredTimers } from '../utils/registered-timers'
import { CLI_MOD_VERSION } from '../../cli-mod/hooks/version.js'
import { sendToClient } from './session-io'
import { LINK_NOTICE_MS } from './submission-deadline'

const { setTimeout, clearTimeout } = registeredTimers('core.pty.cli-mod-link')

/** A CLI that has not connected this long after its start is reported. */
export const LINK_START_MS = 15_000

/** The scheduler state of the CLI process (R, S, D, T…): tells a stopped or
 *  disk-bound CLI from one that runs but does not answer. Linux only. */
function processState(pid: number | undefined): string | undefined {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3)
  } catch {
    return undefined
  }
}

export class CliModLink {
  private connected = false
  private state: 'never' | 'lost' = 'never'
  private since = Date.now()
  private shown = false
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly session: PtySession,
    private readonly ownsTerminal: () => boolean,
  ) {
    this.arm(LINK_START_MS)
  }

  /** The CLI's mod answered. */
  contact(): void {
    if (this.connected) return
    this.connected = true
    clearTimeout(this.timer)
    // An ordinary start is no event; a late one and every return are.
    if (this.state === 'lost' || this.shown) this.log('cli_mod_back')
    this.clear()
  }

  /** The lease ended; `since` is the CLI's last answer. */
  lost(since = Date.now()): void {
    if (!this.connected && this.state === 'lost') return
    this.connected = false
    this.state = 'lost'
    this.since = since
    this.log('cli_mod_lost', { cliState: processState(this.session.pty.pid) })
    this.arm(LINK_NOTICE_MS - (Date.now() - since))
  }

  /** The chat attached again: what it shows may be out of date. */
  publish(): void {
    const cliLink = this.shown ? { state: this.state, silentMs: Date.now() - this.since } : null
    sendToClient(this.session.ws, {
      type: 'session:activity',
      sessionId: this.session.id,
      hookDriven: true,
      cliLink,
    })
  }

  /** The CLI ends or leaves this chat: nothing is left to wait for. */
  close(): void {
    clearTimeout(this.timer)
    this.clear()
  }

  private clear(): void {
    if (!this.shown) return
    this.shown = false
    this.publish()
  }

  private arm(delay: number): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(
      () => {
        if (!this.ownsTerminal()) return
        this.shown = true
        if (this.state === 'never') this.log('cli_mod_not_connected')
        this.publish()
      },
      Math.max(0, delay),
    )
    this.timer.unref?.()
  }

  private log(event: LifecycleEvent, fields: LifecycleFields = {}): void {
    lifecycleLog(event, { sessionId: this.session.id, silentMs: Date.now() - this.since, ...fields })
  }
}

/** The mod was not loaded into this CLI: chat messages go through the terminal. */
export function cliModNotLoaded(sessionId: string, answer?: string): undefined {
  lifecycleLog('cli_mod_not_loaded', {
    sessionId,
    modSkip: answer === undefined ? 'transport' : answer ? 'version' : 'probe',
    cliVersion: answer?.split(' ', 1)[0],
    requiredVersion: CLI_MOD_VERSION,
  })
}
