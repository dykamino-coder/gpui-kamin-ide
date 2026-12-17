import type { IPty } from 'node-pty'

const known = new WeakSet<IPty>()
const active = new Set<IPty>()

/** Count physical terminals, including admin terminals and usage probes. An
 * owned terminal stays counted until its output worker and native handles end. */
export function trackPty<T extends IPty>(pty: T, released?: Promise<void>): T {
  if (known.has(pty)) return pty
  known.add(pty)
  active.add(pty)
  const remove = () => {
    active.delete(pty)
  }
  if (released) void released.then(remove, remove)
  else pty.onExit(remove)
  return pty
}

export function activePtyCount(): number {
  return active.size
}
