import type { JSX } from 'preact'
import type { PluginContentCounts } from '@kamin/bridge-contracts/types'
import { PluginBadge } from './PluginBadge'
import styles from './PluginBadges.module.css'

type Counts = Partial<PluginContentCounts>

interface Props {
  counts: Counts | undefined
}

export function PluginBadges({ counts }: Props): JSX.Element | null {
  if (!counts) return null

  const badges: JSX.Element[] = []
  function add(count: number | undefined, icon: string, label: string) {
    if (count) badges.push(<PluginBadge key={label} icon={'fas fa-' + icon}
      label={count + ' ' + label + (count === 1 ? '' : 's')} />)
  }
  add(counts.commands, 'terminal', 'command')
  add(counts.agents, 'robot', 'agent')
  add(counts.skills, 'magic', 'skill')
  add(counts.mcpServers, 'plug', 'MCP server')
  add(counts.lspServers, 'server', 'language server')
  add(counts.hooks, 'anchor', 'hook')

  if (badges.length === 0) return null

  return <div class={styles.container}>{badges}</div>
}
