import type { ExtensionSource } from './extension-source.js'

export interface SkillItem {
  canDelete: boolean
  name: string
  fileName: string
  description: string
  path: string
  source: string
  /** The program whose folder holds one of the person's own. */
  from?: ExtensionSource
  /** `false`: chats do not get it. */
  enabled?: boolean
  /** Optional label; invocation always uses the canonical catalog name. */
  displayName?: string
  argumentHint?: string
  shell?: string
  version?: string
  whenToUse?: string
  disableModelInvocation?: boolean
}
