// What the person sees before an agent changes an extension of this host. The
// change is made only after they allow it, in every permission mode.
import type { ExtensionKind } from './extension-item.js'
import type { PluginContentCounts } from './plugin-contents.js'

export type ExtensionAction = 'install' | 'update' | 'enable' | 'disable' | 'remove'

/** Something that the extension starts on this computer, or an address it connects to. */
export interface ExtensionRun {
  kind: 'hook' | 'connector' | 'language-server' | 'monitor'
  /** The event of a hook, the name of the others. */
  name: string
  /** As its files have it, without the values of secrets. */
  command: string
}

export interface ExtensionReview {
  action: ExtensionAction
  kind: ExtensionKind
  id: string
  name: string
  description?: string
  version?: string
  /** The version that is there now. */
  before?: string
  /** A marketplace, a repository with its commit, or a folder. */
  source?: string
  holds?: PluginContentCounts
  runs: ExtensionRun[]
  /** Plugins it needs, which are installed or turned on with it. */
  also?: Array<{ id: string; version?: string; runs: ExtensionRun[] }>
  notes?: string[]
}
