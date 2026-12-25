import type { ExtensionSource } from './extension-source.js'

/** A subagent the CLI can run, as the host lists it (`agents:list`) and the
 *  Customize panel shows it: its file, front matter and where it comes from. */
export interface AgentInfo {
  name: string
  fileName: string
  description: string
  model: string | null
  tools: string[]
  path: string
  source: string
  /** The program whose folder holds one of the person's own. */
  from?: ExtensionSource
  /** `false`: chats do not get it. */
  enabled?: boolean
  color?: string
  effort?: string | number
  maxTurns?: number
  disallowedTools?: string[]
  memory?: string
  isolation?: string
  background?: boolean
  skills?: string[]
}
