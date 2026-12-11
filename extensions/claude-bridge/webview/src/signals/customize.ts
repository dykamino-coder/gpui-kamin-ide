import { signal } from '@preact/signals'
import type { ExternalMcpServerInfo } from '../../shared/types'

export interface SkillItem {
  name: string
  fileName: string
  description: string
  path: string
  source: string
}

export const mcpServers = signal<ExternalMcpServerInfo[]>([])
