import type { ClientMessage } from '@kamin/bridge-contracts/client-frames'
// The hook-configuration handshake of a session start. A reopened chat does
// not wait for the client's hook upload: the server shows its history at once
// and holds the CLI until `session:config-ready`. A cold start holds the CLI;
// a live attach asks for the same upload by id (`session:config-request`).
import type { SessionSocket } from '../transport/socket.js'

export interface ConfigResult {
  hookSyncFailed: boolean
  codexHookProtocol: 1
}

export interface ConfigHost<S extends SessionSocket> {
  /** Upload this client's hook snapshot; true when it succeeded. */
  prepare(): Promise<boolean>
  /** The upload state the status shows changed. */
  changed(): void
  /** The link's current socket. */
  socket(): S | null
  /** Whether `socket` is the current, open socket. */
  current(socket: S): boolean
  send(frame: ClientMessage): void
}

export class ConfigHandshake<S extends SessionSocket> {
  /** The last upload failed: the status shows it until a later one (the server retries) succeeds. */
  failed = false
  private wait: { sock: S; held?: boolean; attachId?: string | undefined; result?: ConfigResult } | null = null

  constructor(private readonly host: ConfigHost<S>) {}

  /** The fields a session start carries about the upload. */
  fields(): ConfigResult {
    return { codexHookProtocol: 1, hookSyncFailed: this.failed }
  }

  /** Upload now and answer the server when both the upload and its request are in. */
  await(sock: S): void {
    const wait: NonNullable<ConfigHandshake<S>['wait']> = { sock }
    this.wait = wait
    void this.host
      .prepare()
      .catch(() => false)
      .then((ready) => {
        if (this.wait !== wait) return
        this.synced(ready)
        wait.result = { hookSyncFailed: !ready, codexHookProtocol: 1 }
        this.answer()
      })
  }

  /** An upload finished; sending never waits for it. */
  synced(ready: boolean): void {
    if (this.failed === !ready) return
    this.failed = !ready
    this.host.changed()
  }

  /** `session:config-request` or `session:created`: true when the frame was the handshake's alone. */
  receive(msg: { type: string; attachId?: string; cliPending?: boolean; reattached?: boolean }): boolean {
    if (msg.type !== 'session:config-request' && msg.type !== 'session:created') return false
    const socket = this.host.socket()
    const request = msg.type === 'session:config-request'
    if (request && socket && (!this.wait || (this.wait.attachId && this.wait.attachId !== msg.attachId))) this.await(socket)
    const wait = this.wait
    if (wait && wait.sock === socket && (request || msg.cliPending)) {
      wait.held = true
      if (request) wait.attachId = msg.attachId
      this.answer()
    } else if (!request && !msg.reattached) this.wait = null
    return request
  }

  private answer(): void {
    const wait = this.wait
    if (!wait?.held || !wait.result) return
    this.wait = null
    if (!this.host.current(wait.sock)) return
    this.host.send({ type: 'session:config-ready', ...(wait.attachId ? { attachId: wait.attachId } : {}), ...wait.result })
  }
}
