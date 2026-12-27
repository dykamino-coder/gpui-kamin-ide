import fs from 'node:fs'
import { enqueueState, jsonChunks, replaceFile } from '@kamin/bridge-host/state-writer'
import { applyShellOperation, defaultShellState, validateShellState } from '@kamin/bridge-contracts/workspace-shell'
import type { WorkspaceBackend, ClientView } from './protocol.js'
import { invokeReply, invokeResult } from '@kamin/bridge-contracts/workspace-protocol'

/** Authoritative shell preferences survive browser disconnects and host restarts. */
export function withWorkspaceShell(backend: WorkspaceBackend, file?: string): WorkspaceBackend {
  let state = defaultShellState()
  if (file && fs.existsSync(file)) {
    try { state = validateShellState(JSON.parse(fs.readFileSync(file, 'utf8'))) }
    catch { throw new Error('Workspace shell state is invalid') }
  }
  const views = new Set<ClientView>()
  type Change = (current: typeof state) => typeof state
  const pending: Change[] = []
  async function commit() {
    // Rebase the next batch on the last successful revision, even after a
    // failed replacement. Each caller keeps its own result for publication.
    const next = pending.splice(0).reduce((current, change) => change(current), state)
    if (next === state) return
    if (file) await replaceFile(file, jsonChunks(next))
    state = next
  }
  return { attach(view) {
    const inner = backend.attach(view)
    views.add(view)
    let closed = false
    const snapshot = () => view.postMessage({ kind: 'event', channel: 'workspace:shell:state', args: [state] })
    return {
      async receive(frame) {
        if (closed) throw new Error('Browser view closed')
        if (frame.kind === 'send' && frame.channel === 'workspace:sync') await snapshot()
        if (frame.kind !== 'invoke' || !['workspace:shell:get', 'workspace:shell:update'].includes(frame.channel)) {
          await inner.receive(frame); return
        }
        let result = state
        try {
          if (frame.channel === 'workspace:shell:update') {
            let invalid = false
            pending.push(current => {
              try { return result = applyShellOperation(current, frame.args[0]) }
              catch { invalid = true; return current }
            })
            if (file) await enqueueState(file, commit, pending)
            else await commit()
            if (invalid) throw new Error('Invalid layout change')
            await Promise.allSettled([...views].map(v => v.postMessage({ kind: 'event', channel: 'workspace:shell:state', args: [result] })))
          }
          if (!closed) await view.postMessage(invokeResult(frame, result))
        } catch {
          if (!closed) await view.postMessage(invokeReply(frame, { ok: false, error: 'Workspace layout could not be saved' }))
        }
      },
      dispose() { if (!closed) { closed = true; views.delete(view); inner.dispose() } },
    }
  } }
}
