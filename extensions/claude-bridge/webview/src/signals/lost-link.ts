// Whether anything the person does here gets through: from this page to its host,
// and from the host to the Bridge server of a chat. Without it an answer that has
// stopped looks like a model that thinks.
import { computed, effect, signal } from '@preact/signals'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { activeTabId, tabs } from './tabs'

/** Most breaks are over by then: nothing blinks for them. A connection that does
 *  not answer has been waited for already. */
const SHORT_BREAK_MS = 2_000

const PAGE = ''
/** Since when, by tab; the page's own link has no tab. */
const lost = signal<ReadonlyMap<string, number>>(new Map())
const breaks = new Map<string, ReturnType<typeof setTimeout>>()

function say(link: string, since: number | undefined): void {
  clearTimeout(breaks.get(link))
  breaks.delete(link)
  if (since === undefined ? !lost.peek().has(link) : lost.peek().has(link)) return
  const next = new Map(lost.peek())
  if (since === undefined) next.delete(link)
  else next.set(link, since)
  lost.value = next
}

function report(link: string, state: 'open' | 'closed' | 'silent'): void {
  if (state === 'open') return say(link, undefined)
  if (lost.peek().has(link)) return
  const since = Date.now()
  if (state === 'silent') return say(link, since)
  if (!breaks.has(link)) breaks.set(link, setTimeout(() => say(link, since), SHORT_BREAK_MS))
}

/** The browser page's connection to its workspace host. */
export const workspaceLink = (state: 'open' | 'closed' | 'silent'): void => report(PAGE, state)

/** Undefined: what was before goes on. An attempt to connect says for a moment
 *  that the chat connects, or that it is disconnected, without saying why. */
function serverLink({ status, transportFailure, retryAttempt, refusal }: TabInfo): 'open' | 'closed' | 'silent' | undefined {
  // Connected still, and the server does not answer.
  if (status === 'connected') return transportFailure === 'timeout' ? 'silent' : 'open'
  if (refusal) return 'open'
  if (status === 'disconnected') return transportFailure ? undefined : 'open'
  if (transportFailure || retryAttempt) return 'closed'
  return status === 'connecting' ? undefined : 'open'
}

effect(() => {
  const now = new Map(tabs.value.map(tab => [tab.id, tab]))
  for (const link of new Set([...lost.peek().keys(), ...breaks.keys(), ...now.keys()])) {
    if (link === PAGE) continue
    const tab = now.get(link)
    const state = tab ? serverLink(tab) : 'open'
    if (state) report(link, state)
  }
})
/** Nothing the person does in this chat gets through now. */
export const linkLost = (tabId: string): boolean => lost.value.has(PAGE) || lost.value.has(tabId)

/** The link of the shown chat that carries nothing, and since when. */
export const lostLink = computed((): { to: 'workspace' | 'server'; since: number } | undefined => {
  const page = lost.value.get(PAGE)
  if (page !== undefined) return { to: 'workspace', since: page }
  const server = lost.value.get(activeTabId.value ?? PAGE)
  return server === undefined ? undefined : { to: 'server', since: server }
})
