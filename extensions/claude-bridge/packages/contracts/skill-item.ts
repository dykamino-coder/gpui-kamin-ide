export interface SkillItem {
  iconKey?: string
  pluginIconKey?: string
  canDelete: boolean
  name: string
  fileName: string
  description: string
  path: string
  source: string
  /** Optional label; invocation always uses the canonical catalog name. */
  displayName?: string
  argumentHint?: string
  shell?: string
  version?: string
  whenToUse?: string
  disableModelInvocation?: boolean
}
