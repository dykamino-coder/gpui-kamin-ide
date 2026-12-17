import { signal } from '@preact/signals'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'

export type { SkillItem } from '@kamin/bridge-contracts/skill-item'

export const mcpServers = signal<ExternalMcpServerInfo[]>([])
