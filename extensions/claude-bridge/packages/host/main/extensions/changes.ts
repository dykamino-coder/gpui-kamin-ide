const listeners = new Set<() => void>()

/** Hears of a change that neither the plugins' nor the connectors' own events tell. */
export function onExtensionsTouched(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The person's skills or the server's report are others now. */
export function extensionsTouched(): void {
  for (const listener of listeners) listener()
}
