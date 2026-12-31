// A session may show history or a running turn before local hooks arrive.
// A new turn must wait. The same upload guards create, resume and live attach.
import type { ClientMessage } from './client-frames.js'
import type { SessionSocket } from '../transport/socket.js'

export interface ConfigResult {
  hookSyncFailed: boolean
  codexHookProtocol: 1
}

export type PrepareSnapshot = (explain?: (advice: string) => void) => Promise<boolean>

export interface ConfigHost<S extends SessionSocket> {
  prepare: PrepareSnapshot
  changed(): void
  socket(): S | null
  current(socket: S): boolean
  send(frame: ClientMessage): void
}

interface Attempt<S> {
  sock: S
  ready?: boolean
  held?: boolean
  shown?: boolean
  attachId?: string | undefined
  cancel?: () => void
}

export class ConfigHandshake<S extends SessionSocket> {
  failed = false
  notice: string | undefined
  private wait: Attempt<S> | null = null

  constructor(private readonly host: ConfigHost<S>) {}

  get pending(): boolean {
    return !!this.wait && !this.wait.ready
  }

  fields(): ConfigResult {
    return { codexHookProtocol: 1, hookSyncFailed: this.failed }
  }

  /** A host that uploads before starting its own transport can record the result. */
  synced(ready: boolean): void {
    if (this.failed === !ready) return
    this.failed = !ready
    this.host.changed()
  }

  /** Retire this attempt. Return true if an earlier failure stays visible through a retry. */
  cancel(retrying = false): boolean {
    this.wait?.cancel?.()
    this.wait = null
    if (retrying && this.failed && this.notice) return true
    this.notice = undefined
    this.failed = false
    return false
  }

  /** A create starts its CLI immediately. A resume asks for history in parallel. */
  async prepare(sock: S, resume = false): Promise<boolean> {
    let visible = this.cancel(true)
    const wait: Attempt<S> = { sock }
    this.wait = wait
    const current = () => this.wait === wait && this.host.current(sock)
    let advice = this.notice ?? ''
    const show = () => {
      if (!current()) return
      visible = true
      const next = advice || 'Syncing workspace hooks.'
      if (this.notice === next) return
      this.notice = next
      this.host.changed()
    }
    const reveal = setTimeout(show, 400)
    wait.cancel = () => clearTimeout(reveal)
    let retry = 1000
    try {
      while (current()) {
        let hint = ''
        let ok = false
        try {
          ok = await this.host.prepare((message) => { hint = message })
        } catch { /* A provider can fail before it returns its promise. */ }
        if (!current()) return false
        if (ok) {
          wait.ready = true
          this.failed = false
          this.notice = undefined
          if (resume) this.answer()
          else this.wait = null
          // A queued submission may need releasing even before the notice showed.
          if (visible || wait.shown || wait.held) this.host.changed()
          return true
        }
        this.failed = true
        advice = (hint || 'Workspace sync failed.') + ' Retrying automatically.'
        if (visible) show()
        // The host joins the latest user and project publications, including
        // a successful retry from another chat. Only the failed scope uploads.
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, retry)
          ;(timer as { unref?: () => void }).unref?.()
          wait.cancel = () => { clearTimeout(reveal); clearTimeout(timer); resolve() }
        })
        retry = Math.min(retry * 2, 5000)
      }
      return false
    } finally {
      clearTimeout(reveal)
    }
  }

  await(sock: S): void {
    void this.prepare(sock, true)
  }

  /** Only the current attach ticket may release a turn. */
  receive(msg: { type: string; attachId?: string; cliPending?: boolean; reattached?: boolean }): boolean {
    if (msg.type !== 'session:config-request' && msg.type !== 'session:created') return false
    const socket = this.host.socket()
    const request = msg.type === 'session:config-request'
    if (request && socket && (!this.wait || (this.wait.attachId && this.wait.attachId !== msg.attachId))) this.await(socket)
    const wait = this.wait
    if (wait && wait.sock === socket && !request) wait.shown = true
    if (wait && wait.sock === socket && (request || msg.cliPending)) {
      wait.held = true
      if (request) wait.attachId = msg.attachId
      this.answer()
    } else if (!request && !msg.reattached && wait?.ready) this.wait = null
    return request
  }

  private answer(): void {
    const wait = this.wait
    if (!wait?.held || !wait.ready) return
    this.wait = null
    if (!this.host.current(wait.sock)) return
    this.host.send({ type: 'session:config-ready', ...(wait.attachId ? { attachId: wait.attachId } : {}), ...this.fields() })
  }
}
