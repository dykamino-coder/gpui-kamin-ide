/** `changed`: which plugins are on, or which of their hooks are allowed, is another on this host.
 *  `uploaded`: the server got a new copy of them, whatever it holds. */
export type PluginStateChange = 'changed' | 'uploaded'

const listeners = new Set<(change: PluginStateChange) => void>()

export function onPluginState(listener: (change: PluginStateChange) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function pluginStateChanged(change: PluginStateChange): void {
  for (const listener of listeners) listener(change)
}