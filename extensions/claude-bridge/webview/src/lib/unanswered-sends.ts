// A message between Enter and the first word of the host. The input is empty by
// then, and the page that sent it may end: cut off from the shell, or replaced.
// So the page writes the message down before it lets it go and strikes it out at
// the first receipt. The next page of the chat asks after what still stands there:
//   the immediate continuation of the person's Enter goes out again under the same
//   identity, which the host takes once, so nothing is sent twice;
//   after a restart, a closed chat, another engine, an Escape or a minute it goes
//   back into the input, unless the host had taken it after all;
//   under another address or account it waits until that one is back.
import { effect, untracked } from '@preact/signals'
import { returnInto, withReturned } from '@kamin/bridge-submissions'
import type { AgentEngine, KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { chatEngine } from '../signals/engine-switch'
import { activeTabId, tabs } from '../signals/tabs'
import { receiveSubmission } from '../signals/submissions'
import { showToast } from '../signals/toasts'
import { submitFromPage } from './native-send'
import { inv } from './bridge-transport'
import { inputDraftPort } from './input-draft-port'

interface Unanswered {
  id: string; chat: string; message: string; draft: WorkspaceDraft; at: number
  /** The chat as it was open then: another one after a restart or a close. */
  tab?: string | undefined
  opened?: string | undefined
  stay?: string | undefined
  account?: string | undefined
  engine?: AgentEngine | undefined
  /** The person took it back: never sent by itself. */
  back?: boolean | undefined
}
const KEY = 'kbridge.unanswered', KEPT = 64, AT_ONCE_MS = 60_000
const sending = new Set<string>()
const settling = new Map<string, number>()
/** Written by this page: a receipt for any other message costs no storage read. */
const written = new Map<string, Unanswered>()
const open = (tabId: string): TabInfo | undefined => tabs.peek().find(tab => tab.id === tabId)
const chatOf = (tabId: string): string => open(tabId)?.chatKey ?? tabId

function read(): Unanswered[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((item): item is Unanswered => typeof item?.id === 'string' &&
      typeof item.chat === 'string' && typeof item.message === 'string' && typeof item.draft?.text === 'string') : []
  } catch { return [] }
}

function write(list: Unanswered[]): boolean {
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list.slice(-KEPT)))
    else localStorage.removeItem(KEY)
    return true
  } catch (error) {
    console.warn('[bridge] a sent message is not kept over a reload', error)
    return false
  }
}
const strike = (id: string): void => { write(read().filter(item => item.id !== id)) }

export function noteSend(tabId: string, id: string, message: string, draft: WorkspaceDraft): TabInfo | undefined {
  const tab = open(tabId)
  const item = { id, chat: chatOf(tabId), message, draft, at: Date.now(), tab: tabId, opened: tab?.createdAt,
    stay: tab?.connectionAuthority, account: tab?.account, engine: chatEngine(tabId) }
  written.set(id, item)
  // Only defer an old frame to the page if it has a persistent copy.
  return write([...read(), item]) ? tab : undefined
}

/** The host has spoken about it, or it never left. */
export function sendAnswered(id: string): void {
  if (written.delete(id)) strike(id)
}

/** Escape takes back what waits: a page that ends now must not send it later. */
export function takeBackSends(tabId: string): void {
  const list = read()
  if (!list.length && !written.size) return
  const chat = chatOf(tabId)
  for (const item of written.values()) if (item.chat === chat) item.back = true
  if (list.some(item => item.chat === chat)) write(list.map(item => item.chat === chat ? { ...item, back: true } : item))
}

/** A message of an earlier page is on its way again and the host has not answered yet. */
export const settlingSends = (tabId: string): boolean => settling.has(tabId)

/** Settles what the pages before this one could not learn the fate of. */
export function settleSends(bridge: KaminBridgeApi, tabId: string): void {
  const tab = open(tabId)
  if (!tab) return
  const chat = chatOf(tabId)
  const waiting = new Map(read().map(item => [item.id, item]))
  for (const item of written.values()) if (!waiting.has(item.id)) waiting.set(item.id, item)
  for (const item of waiting.values()) {
    if (item.chat !== chat || sending.has(item.id) || item.account !== tab.account) continue
    if (written.has(item.id) && written.get(item.id)?.stay === tab.connectionAuthority) continue
    sending.add(item.id)
    settling.set(tabId, (settling.get(tabId) ?? 0) + 1)
    void settle(bridge, tab, item).catch(error => {
      console.warn('[bridge] a sent message waits for the next page', error)
    }).finally(() => {
      sending.delete(item.id)
      const left = settling.get(tabId)! - 1
      if (left) settling.set(tabId, left)
      else settling.delete(tabId)
      // Another replacement may have arrived during this query. Its tab
      // notification skipped the in-flight identity. Check it once now.
      const current = open(tabId)
      if (current && current.connectionAuthority !== tab.connectionAuthority) settleSends(bridge, tabId)
    })
  }
}

/** For the chat in front of the person: when it is opened, and when its page is shown again. */
export function settleShownChat(bridge: KaminBridgeApi): void {
  let chat: string | undefined
  let authority: string | undefined
  // Struck while this page was still loading (the shell's script hears it first).
  const early = window as { __kaminEscaped?: boolean }
  const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') early.__kaminEscaped = true }
  document.addEventListener('keydown', escape, true)
  const now = () => {
    if (!chat || document.hidden) return
    document.removeEventListener('keydown', escape, true)
    if (early.__kaminEscaped) { delete early.__kaminEscaped; takeBackSends(chat) }
    settleSends(bridge, chat)
  }
  effect(() => {
    const id = activeTabId.value
    const tab = tabs.value.find(tab => tab.id === id)
    if (!id || !tab || (id === chat && authority === tab.connectionAuthority)) return
    chat = id
    authority = tab.connectionAuthority
    untracked(now)
  })
  document.addEventListener('visibilitychange', now)
}

async function settle(bridge: KaminBridgeApi, tab: TabInfo, item: Unanswered): Promise<void> {
  const { id, message, draft } = item
  // A lost receipt is not a lost send. The original enters this same FIFO
  // before our question, including when it was still being filed on disk.
  const admission = async () => {
    const answer = await inv('submission:draft', tab.id, id, 'admission') as { admitted?: unknown } | null
    if (typeof answer?.admitted !== 'boolean') throw new Error('Message admission is unknown')
    return { admitted: answer.admitted }
  }
  const { admitted } = await admission()
  if (admitted) { written.delete(id); strike(id); return }
  // While the question was in flight the person may have pressed Escape,
  // switched accounts, edited the next draft, or received the missing receipt.
  const current = open(tab.id)
  if (!current || current.connectionAuthority !== tab.connectionAuthority || current.account !== item.account ||
    chatOf(tab.id) !== item.chat) return
  const pending = read().find(row => row.id === id) ?? written.get(id)
  if (!pending) return
  // The supervised host restores this exact tab id and creation time. A
  // closed/reopened chat or a cold launch has a different pair.
  const same = (!!item.stay && item.stay === current.connectionAuthority) ||
    (!!item.opened && item.tab === tab.id && item.opened === current.createdAt)
  const age = Date.now() - item.at
  let why = pending.back || written.get(id)?.back ? 'You pressed Escape.'
    : !same ? 'The chat was reopened.'
    : item.engine !== chatEngine(tab.id) ? 'The agent changed.'
    : age < 0 || age >= AT_ONCE_MS ? 'The one-minute retry window expired.' : ''
  if (!why) {
    written.set(id, { ...pending, stay: current.connectionAuthority })
    try {
      submitFromPage(bridge, current, tab.id, message, id, draft)
    } catch {
      why = 'The chat could not send the message.'
    }
    if (!why) {
      if ((await admission()).admitted) { written.delete(id); strike(id); return }
      if (!written.has(id) || open(tab.id)?.connectionAuthority !== current.connectionAuthority) return
      why = 'The host did not accept the message.'
    }
  }
  const port = inputDraftPort()
  if (!port) return
  port.edit(tab.id, current =>
    returnInto(current, draft, undefined, false).verdict === 'held' ? current : withReturned(current, draft).draft)
  if (written.has(id)) receiveSubmission(tab.id, { id, state: 'cancelled', warning: why })
  strike(id)
  if (typeof window !== 'undefined') showToast({ type: 'info', title: 'Message returned to the input', message: why })
}
