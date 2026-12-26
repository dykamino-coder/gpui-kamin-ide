// ManageBridgeExtension: changes what extends the agents on this host. Every
// change is shown to the person first, whatever the chat may do without asking.
import type { ExtensionChange, ExtensionItem } from '@kamin/bridge-contracts/extension-item'
import type { ExtensionAction } from '@kamin/bridge-contracts/extension-review'
import { capabilitiesOf, type ExtensionPickup } from '@kamin/bridge-contracts/engine-capabilities'
import { hostExtensions } from '../../extensions/host-extensions'
import { itemText } from '../../extensions/list-text'
import type { Approve } from '../../extensions/review'
import type { ToolCallContext } from '../tool-context'
import { errorResult, textResult, type McpResult } from '../tool-result'

const DONE: Record<ExtensionAction, string> = { install: 'Installed', update: 'Updated', enable: 'Turned on', disable: 'Turned off', remove: 'Removed' }
const PICKUP: Record<ExtensionPickup, string> = {
  'at-once': 'This chat has the change now.',
  'after-turn': 'This chat takes the change once this turn has ended.',
  'next-start': 'This chat takes the change after the user presses "Reconnect session" in its header; the conversation stays. New chats have it.',
  unverified: 'New chats have the change. It is not known whether this chat takes it before the user presses "Reconnect session" in its header.',
}

class NotApproved extends Error {}
const given = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined

/** When this chat works with the change: a fact of its engine. */
function pickup(id: string, item: ExtensionItem | null, engine: string | undefined): string {
  const facts = capabilitiesOf(engine)?.extensionPickup
  const [kind] = id.split('/')
  if (kind === 'connector' || id.includes('/connector/')) return PICKUP['at-once']
  if (!facts || !kind || !Object.hasOwn(facts, kind)) return ''
  const own = facts[kind as keyof typeof facts]
  const contents = kind === 'plugin' ? item?.contents : undefined
  if (!contents) return PICKUP[own]
  const agents = contents.agents && facts.agent !== own ? ' Its agents come after "Reconnect session" in the header of the chat.' : ''
  if (own !== 'next-start' || !(contents.hooks || contents.mcpServers)) return PICKUP[own] + agents
  if (!(contents.skills || contents.commands || contents.agents || contents.lspServers)) return PICKUP[contents.hooks ? facts.hook : 'at-once']
  const early = [contents.hooks && 'hooks', contents.mcpServers && 'connectors'].filter(Boolean).join(' and ')
  return `${PICKUP[own]} Its ${early} do not wait for that.`
}

function answer(action: ExtensionAction, id: string, { item, server }: ExtensionChange, engine: string | undefined): string {
  if (action === 'update' && server.state === 'not-needed') return `${id} is up to date. Nothing was changed, and the user was not asked.`
  const reached = server.state === 'accepted' || server.state === 'not-needed'
  return [
    `${DONE[action]} ${item?.id ?? id}.`,
    ...(item ? [itemText(item, { engine })] : []),
    reached ? pickup(item?.id ?? id, item, engine) : `The chats do not get the change: ${server.reason ?? 'the server did not take it.'}`,
  ].filter(Boolean).join('\n')
}

async function install(input: Record<string, unknown>, cwd: string | undefined, approve: Approve): Promise<ExtensionChange> {
  const { operations } = hostExtensions()
  const source = given(input.source)
  if (!source) throw new Error('install needs a source.')
  const replace = input.replace === true
  const [ref, folder] = [given(input.ref), given(input.path)]
  if (/^[a-z][a-z+.-]*:\/\//i.test(source)) {
    return operations.install({ git: source, ...(ref ? { ref } : {}), ...(folder ? { path: folder } : {}) }, { replace }, undefined, approve)
  }
  if (ref || folder) throw new Error('ref and path are for a Git repository.')
  const [, name, marketplace] = /^([^@/\\]+)@([^@/\\:]+)$/.exec(source) ?? []
  if (name && marketplace) return operations.install({ marketplace, name }, {}, undefined, approve)
  if (!cwd) throw new Error('This chat has no working directory to take a folder from.')
  return operations.installFromWorkspace(source, cwd, replace, approve)
}

export async function manageBridgeExtension(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const { action } = input
  if (typeof action !== 'string' || !Object.hasOwn(DONE, action)) return errorResult(`action must be one of ${Object.keys(DONE).join(', ')}.`)
  const does = action as ExtensionAction
  const ask = context?.askPerson
  if (!ask) return errorResult('Nothing was changed: this chat cannot show the user a card to approve it.')
  const approve: Approve = async (review) => {
    const outcome = await ask(review)
    if (!outcome.allowed) throw new NotApproved(outcome.reason)
  }
  const { extensions, operations, engineOf } = hostExtensions()
  const engine = context.tabId ? engineOf(context.tabId) : undefined
  try {
    if (does === 'install') {
      const change = await install(input, context.cwd, approve)
      return textResult(answer(does, change.item?.id ?? 'it', change, engine))
    }
    const id = given(input.id)
    if (!id) return errorResult(`${does} needs the id that list gives.`)
    const item = (await extensions.list(context.cwd ? { cwd: context.cwd } : {})).items.find((one) => one.id === id)
    if (!item) return errorResult(`There is no extension ${id}. BridgeExtensions list gives the ids.`)
    if (does !== 'update' && does !== 'remove' && item.enabled === (does === 'enable')) return textResult(`${id} is ${item.enabled ? 'on' : 'off'} already. Nothing was changed.`)
    const change = does === 'update' ? await operations.update(id, undefined, approve) : await operations[does](id, approve)
    return textResult(answer(does, id, change, engine))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    if (error instanceof NotApproved) return errorResult(`Nothing was changed. ${reason}. Do not try it another way unless the user asks for it.`)
    return errorResult(reason)
  }
}
