// Command views follow execution-owner changes, not the passage of time.
const listeners = new Set<(sessionId: string) => void>()

export function commandsChanged(sessionId: string): void {
  for (const listener of listeners) listener(sessionId)
}

export function onCommandsChanged(listener: (sessionId: string) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
