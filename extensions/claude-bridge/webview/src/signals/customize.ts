import { signal } from '@preact/signals'
import type { ExternalMcpServerInfo } from '../../shared/types'

export type { SkillItem } from '../../shared/skill-item'

export const mcpServers = signal<ExternalMcpServerInfo[]>([])
