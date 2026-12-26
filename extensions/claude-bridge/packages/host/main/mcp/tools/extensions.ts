// BridgeExtensions: what extends the agents on this host, for the agent.
import type { ExtensionKind } from '@kamin/bridge-contracts/extension-item'
import { hostExtensions } from '../../extensions/host-extensions'
import { listText, shortText } from '../../extensions/list-text'
import { searchMarketplaces } from '../../marketplace/search'
import type { ToolCallContext } from '../tool-context'
import { errorResult, textResult, type McpResult } from '../tool-result'

const KINDS: readonly ExtensionKind[] = ['plugin', 'skill', 'agent', 'command', 'connector']
const FOUND = 30
const given = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined

async function search(query: string): Promise<McpResult> {
  const { found, marketplaces, unreadable } = await searchMarketplaces(query)
  if (!marketplaces.length) return textResult('The user has no marketplaces. They are added in KBridge under Customize, Plugins.')
  return textResult([
    found.length ? `${found.length} found in ${marketplaces.join(', ')}.` : `Nothing found in ${marketplaces.join(', ')}.`,
    ...unreadable.map((name) => `The marketplace ${name} could not be read.`),
    ...found.slice(0, FOUND).map(({ name, marketplace, version, installed, description }) =>
      `- ${name}@${marketplace}${version ? ` ${version}` : ''}${installed ? ' (installed)' : ''}${description ? `: ${shortText(description)}` : ''}`),
    ...(found.length > FOUND ? [`${found.length - FOUND} more are not shown. Search with more words.`] : []),
  ].join('\n'))
}

export async function bridgeExtensions(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const { action } = input
  if (action === 'search') return search(given(input.query) ?? '')
  if (action !== 'list' && action !== 'check') return errorResult('action must be list, check or search.')
  const kind = KINDS.find((one) => one === input.kind)
  if (input.kind !== undefined && !kind) return errorResult(`kind must be one of ${KINDS.join(', ')}.`)
  const id = given(input.id)
  const { extensions, engineOf } = hostExtensions()
  const cwd = context?.cwd ? { cwd: context.cwd } : {}
  const list = action === 'check' ? await extensions.check({ ...cwd, ...(id ? { id } : {}) }) : await extensions.list(cwd)
  if (id && !list.items.some((item) => item.id === id)) return errorResult(`There is no extension ${id}. list gives the ids.`)
  return textResult(listText(list, { kind, id, full: action === 'check' || !!id, engine: context?.tabId ? engineOf(context.tabId) : undefined }))
}
