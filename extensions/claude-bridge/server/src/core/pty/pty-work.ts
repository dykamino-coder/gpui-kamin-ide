// Temporary work belongs to one PTY and ends when that is replaced or exits.
import type { IPty } from 'node-pty'
import type { PtySession } from '../types/pty'

interface Work {
  kinds: Map<string, () => void>
  exit?: { dispose(): void }
}
const work = new WeakMap<IPty, Work>()

/** Read only on a diagnostic request; never traverse work on an output chunk. */
export function ptyWorkDiagnostics(pty: IPty) {
  const owned = work.get(pty)
  return {
    kinds: Object.fromEntries([...(owned?.kinds.keys() ?? [])].map((kind) => [kind, 1])),
    exitListeners: owned?.exit ? 1 : 0,
  }
}

export function disposePtyWork(pty: IPty): void {
  const owned = work.get(pty)
  if (!owned) return
  work.delete(pty)
  owned.exit?.dispose()
  for (const stop of owned.kinds.values()) stop()
  owned.kinds.clear()
}

/** Returns what ends the registration; new work of the same kind first ends the one before. */
export function registerPtyWork(session: PtySession, kind: string, stop: () => void): () => void {
  const pty = session.pty
  work.get(pty)?.kinds.get(kind)?.()
  let owned = work.get(pty)
  if (!owned) {
    owned = { kinds: new Map() }
    work.set(pty, owned)
    // One subscription to the exit serves all temporary work of this PTY.
    owned.exit = pty.onExit?.(() => disposePtyWork(pty))
  }
  const bucket = owned
  bucket.kinds.set(kind, stop)
  return () => {
    if (bucket.kinds.get(kind) !== stop) return
    bucket.kinds.delete(kind)
    if (bucket.kinds.size || work.get(pty) !== bucket) return
    work.delete(pty)
    bucket.exit?.dispose()
  }
}
