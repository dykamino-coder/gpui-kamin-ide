import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { sendToWorkspaceHost, type WebviewApi } from '../lib/webview-api'
import { ownErrors } from '../lib/own-errors'

interface Screen {
  ptyId: string; profile: { id: string }; cols: number; rows: number
  screen: string; sequence: number; exitCode?: number; truncated?: boolean; outputError?: string
}
interface Options {
  api: WebviewApi
  bridge: Pick<KaminBridgeApi, 'ptySpawn' | 'ptyKill'>
  tabId: string
  cwd: string
  terminal: { cols: number; rows: number; reset(): void; resize(cols: number, rows: number): void; write(data: string, callback?: () => void): void }
  onIdentity(ptyId: string | null): void
  onProfile(shellId: string): void
}

/** Output waiting for xterm above this is dropped and the screen is re-synced
 *  from the host's bounded snapshot (which carries the cursor), instead of
 *  holding every byte while the projection falls behind. */
export const PENDING_OUTPUT_LIMIT = 8 * 1024 * 1024

/** Disposable projection of the host's terminal. Only explicit UI actions mutate it. */
export function attachWorkspaceTerminal(options: Options): { selectShell(shellId: string): void; dispose(): void } {
  const { api, bridge, terminal, tabId } = options
  let descriptor: string | undefined
  let sequence = -1
  let ready = false, disposed = false, offline = false, canCreate = true, spawning = false
  let rendering = Promise.resolve()
  const write = (data: string) => new Promise<void>(resolve => terminal.write(data, resolve))
  function render(operation: () => Promise<void>): void {
    rendering = rendering.then(async () => { if (!disposed) await operation() }).catch(() => {
      ready = false; options.onIdentity(null)
    })
  }
  let revision = 0
  function report(message: string): void {
    const current = revision
    render(async () => { if (current === revision) await write(`\r\n[${message}]\r\n`) })
  }
  // Deltas wait here, not as one promise closure per frame: a single drain in
  // the render chain writes them coalesced, each after xterm parsed the last.
  let pending: string[] = []
  let pendingChars = 0
  let replacement: Screen | undefined
  let draining = false
  let resyncing = false
  async function restore(snapshot: Screen): Promise<void> {
    options.onIdentity(null)
    terminal.reset()
    terminal.resize(snapshot.cols, snapshot.rows)
    await write(snapshot.screen)
    if (snapshot.truncated) await write('\r\n[Older host scrollback omitted by snapshot size limit]\r\n')
    if (snapshot.outputError) await write(`\r\n[${snapshot.outputError}]\r\n`)
    if (snapshot.exitCode !== undefined) await write(`\r\n[shell exited: ${snapshot.exitCode}]\r\n`)
    if (!disposed && !replacement && descriptor === snapshot.ptyId) {
      options.onProfile(snapshot.profile.id)
      options.onIdentity(ready && !offline ? descriptor : null)
    }
  }
  function drain(): void {
    if (draining) return
    draining = true
    render(async () => {
      try {
        // A reset cannot interrupt xterm's current parse. Always apply the latest
        // replacement before touching any deltas received after that snapshot.
        while ((replacement || pending.length) && !disposed) {
          if (replacement) {
            const snapshot = replacement
            replacement = undefined
            await restore(snapshot)
            continue
          }
          const batch = pending.join('')
          pending = []
          pendingChars = 0
          await write(batch)
        }
      } finally { draining = false }
    })
  }
  function queueOutput(data: string): void {
    pending.push(data)
    pendingChars += data.length
    if (pendingChars > PENDING_OUTPUT_LIMIT) {
      // Too far behind: what waits is superseded by a fresh host snapshot.
      pending = []
      pendingChars = 0
      if (!resyncing) { resyncing = true; sync() }
      return
    }
    drain()
  }
  function sync(): void {
    try { sendToWorkspaceHost(api, 'workspace:terminal-sync', tabId) }
    catch (error) { report(String(error)) }
  }
  function spawn(shellId?: string): void {
    if (spawning) { report('Terminal operation already pending'); return }
    spawning = true
    ready = false
    options.onIdentity(null)
    void ownErrors(bridge).ptySpawn({ tabId, shellId, cwd: options.cwd, cols: Math.max(20, terminal.cols), rows: Math.max(5, terminal.rows) })
      .then(() => { if (!disposed && !offline) sync() })
      .catch(error => { if (!disposed) report(`Terminal outcome may be unknown: ${String(error)}`) })
      .finally(() => { spawning = false })
  }
  const offMessage = api.onHostMessage!((frame: unknown) => {
    const f = frame as { kind?: string; channel?: string; args?: unknown[] } | null
    if (disposed || f?.kind !== 'event') return
    if (f.channel === 'bridge:reconnected') { offline = false; sync(); return }
    if (f.channel === 'workspace:terminal-state' && f.args?.[1] === tabId) {
      if (offline) return
      const snapshot = f.args[0] as Screen | null
      if (!snapshot) {
        descriptor = undefined; ready = false; options.onIdentity(null)
        if (canCreate) { canCreate = false; spawn() }
        else {
          revision++
          report('Terminal no longer available. Select a shell to start again.')
        }
        return
      }
      canCreate = false
      if (descriptor === snapshot.ptyId && snapshot.sequence < sequence) return
      ready = false
      options.onIdentity(null)
      descriptor = snapshot.ptyId
      sequence = snapshot.sequence
      ready = snapshot.exitCode === undefined && !snapshot.outputError
      // Deltas queued before this snapshot are part of its screen.
      pending = []
      pendingChars = 0
      resyncing = false
      revision++
      replacement = snapshot
      drain()
    } else if (f.channel === 'pty:data' || f.channel === 'pty:exit') {
      const event = f.args?.[0] as { ptyId: string; data?: string; sequence: number; exitCode?: number; outputError?: string } | undefined
      if (!ready || offline || !event || event.ptyId !== descriptor || event.sequence <= sequence) return
      sequence = event.sequence
      if (f.channel === 'pty:data') { if (!resyncing) queueOutput(event.data!) }
      else {
        ready = false; options.onIdentity(null)
        if (event.outputError) report(event.outputError)
        report(`shell exited: ${event.exitCode}`)
      }
    } else if (f.channel === 'workspace:terminal-removed') {
      const event = f.args?.[0] as { ptyId: string; tabId: string } | undefined
      if (event?.tabId !== tabId || event.ptyId !== descriptor) return
      descriptor = undefined; ready = false; options.onIdentity(null)
    }
  })
  const offDisconnect = api.onDisconnect!(() => {
    offline = true; canCreate = false; ready = false; options.onIdentity(null)
    report('Connection lost. Waiting for terminal state.')
  })
  sync()
  return {
    selectShell(shellId) {
      if (disposed || offline || spawning) { report('Terminal unavailable or operation pending'); return }
      try {
        if (descriptor) bridge.ptyKill(descriptor)
        descriptor = undefined
        canCreate = false
        spawn(shellId)
      } catch (error) { report(String(error)) }
    },
    dispose() {
      disposed = true
      pending = []
      replacement = undefined
      offMessage(); offDisconnect()
      options.onIdentity(null)
    },
  }
}
