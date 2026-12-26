// The extensions of this host for the agent's tools. The page's channels and
// they use one list and one line of changes.
import type { ExtensionOperations } from './operations'
import type { Extensions } from './service'

export interface HostExtensions {
  extensions: Pick<Extensions, 'list' | 'check'>
  operations: Pick<ExtensionOperations, 'install' | 'installFromWorkspace' | 'update' | 'enable' | 'disable' | 'remove'>
  /** The engine of a chat. */
  engineOf: (tabId: string) => string | undefined
}

let current: HostExtensions | undefined

/** Answers the way to take it back. */
export function offerExtensions(offered: HostExtensions): () => void {
  current = offered
  return () => { if (current === offered) current = undefined }
}

export function hostExtensions(): HostExtensions {
  if (!current) throw new Error('This host has no list of extensions.')
  return current
}
