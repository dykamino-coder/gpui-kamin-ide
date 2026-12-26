// The list of extensions as the agent reads it: one line for each, then what is
// wrong with it. Those with a problem come first.
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { ExtensionItem, ExtensionKind, ExtensionList } from '@kamin/bridge-contracts/extension-item'
import { HOOK_ENGINE_LABELS } from '@kamin/bridge-contracts/hook-events'

export interface ListView {
  kind?: ExtensionKind | undefined
  /** This one and its parts. */
  id?: string | undefined
  /** The engine of the chat that asks. */
  engine?: string | undefined
  /** Names every engine and the tools of a connector. */
  full?: boolean
}

const ROWS = 100
const PARTS = [['skills', 'skill'], ['agents', 'agent'], ['commands', 'command'], ['hooks', 'hook'], ['mcpServers', 'connector'], ['lspServers', 'language server']] as const

export function shortText(text: string, most = 160): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > most ? `${line.slice(0, most - 1)}…` : line
}

function holds({ contents }: ExtensionItem): string {
  const parts = contents ? PARTS.filter(([key]) => contents[key]).map(([key, name]) => `${contents[key]} ${name}${contents[key] === 1 ? '' : 's'}`) : []
  return parts.length ? ` Holds ${parts.join(', ')}.` : ''
}

function engineLines(item: ExtensionItem, { engine, full }: ListView): string[] {
  if (full && item.unchecked) return [`Engines not checked: ${item.unchecked}`]
  return (Object.entries(item.engines) as Array<[AgentEngineId, NonNullable<ExtensionItem['engines'][AgentEngineId]>]>)
    .filter(([id, { runs }]) => full || (id === engine && !runs))
    .map(([id, { runs, reason }]) =>
      `${HOOK_ENGINE_LABELS[id]}${id === engine ? ' (this chat)' : ''}: ${runs ? 'runs' : 'does not run'}${reason ? `, ${reason}` : ''}`)
}

export function itemText(item: ExtensionItem, view: ListView): string {
  const state = item.enabled ? item.state ?? 'on' : 'off'
  const from = item.repository ? ` From ${item.repository.git} at ${item.repository.commit.slice(0, 12)}.` : ''
  const about = item.description ? `: ${shortText(item.description)}` : ''
  return [
    `- ${item.id}${item.version ? ` ${item.version}` : ''} (${state})${about}${about && !/[.!?…]$/.test(about) ? '.' : ''}${holds(item)}${from}`,
    ...item.problems.map(({ text, fix }) => `  Problem: ${text}${fix ? ` ${fix}` : ''}`),
    ...engineLines(item, view).map((line) => `  ${line}`),
    ...(view.full && item.tools ? [`  Tools: ${item.tools.join(', ')}`] : []),
  ].join('\n')
}

/** What a list without a question leaves out: a plugin's line counts its parts and tells what is wrong with them. */
const isPart = (item: ExtensionItem) => item.kind !== 'plugin' && item.from.startsWith('plugin:')

export function listText(list: ExtensionList, view: ListView): string {
  const { kind, id } = view
  const asked = list.items
    .filter((item) => (!kind || item.kind === kind) && (id === undefined || item.id === id || item.id.startsWith(`${id}/`)))
  const shown = (kind || id !== undefined ? asked : asked.filter((item) => !isPart(item)))
    .sort((a, b) => Number(b.problems.length > 0) - Number(a.problems.length > 0))
  const broken = shown.filter(({ problems }) => problems.length).length
  const rows = shown.slice(0, ROWS)
  return [
    shown.length ? `${shown.length} found, ${broken || 'none'} with a problem.` : 'Nothing found.',
    ...list.unreadable.map(({ kinds, error }) => `Not in the list, because they could not be read: ${kinds.join(', ')}. ${error}`),
    ...rows.map((item) => itemText(item, view)),
    ...(shown.length > rows.length ? [`${shown.length - rows.length} more are not shown. Ask with kind or id.`] : []),
  ].join('\n')
}
