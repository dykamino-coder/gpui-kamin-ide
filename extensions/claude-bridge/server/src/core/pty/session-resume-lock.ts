import { startupStep } from './session-startup'

/** Keep alias ownership until this resume finishes, including its failure paths. */
export async function acquireResumeLock(
  locks: Map<string, Promise<void>>,
  key: string,
  signal: AbortSignal,
): Promise<() => void> {
  while (locks.has(key)) {
    const owner = locks.get(key)!
    await startupStep(signal, 'Waiting for conversation ownership', () => owner.catch(() => {}))
  }
  signal.throwIfAborted()
  let resolveLock!: () => void
  const lock = new Promise<void>((resolve) => {
    resolveLock = resolve
  })
  locks.set(key, lock)
  return () => {
    if (locks.get(key) === lock) locks.delete(key)
    resolveLock()
  }
}
