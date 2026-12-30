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
import { inv } from './bridge-transport'
import { inputDraftPort } from './input-draft-port'

interface Unanswered {
  id: string; chat: string; message: string; draft: WorkspaceDraft; at: number
  /** The chat as it was open then: another one after a restart or a close. */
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
const written = new Set<string>()
const open = (tabId: string): TabInfo | undefined => tabs.peek().find(tab => tab.id === tabId)
const chatOf = (tabId: string): string => open(tabId)?.chatKey ?? tabId

function read(): Unanswered[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((item): item is Unanswered => typeof item?.id === 'string' &&
      typeof item.chat === 'string' && typeof item.message === 'string' && typeof item.draft?.text === 'string') : []
  } catch { return [] }
}

function write(list: Unanswered[]): void {
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list.slice(-KEPT)))
    else localStorage.removeItem(KEY)
  } catch (error) { console.warn('[bridge] a sent message is not kept over a reload', error) }
}
const strike = (id: string): void => write(read().filter(item => item.id !== id))

export function noteSend(tabId: string, id: string, message: string, draft: WorkspaceDraft): void {
  written.add(id)
  const tab = open(tabId)
  write([...read(), { id, chat: chatOf(tabId), message, draft, at: Date.now(),
    stay: tab?.connectionAuthority, account: tab?.account, engine: chatEngine(tabId) }])
}

/** The host has spoken about it, or it never left. */
export function sendAnswered(id: string): void {
  if (written.delete(id)) strike(id)
}

/** Escape takes back what waits: a page that ends now must not send it later. */
export function takeBackSends(tabId: string): void {
  const list = read()
  if (!list.length) return
  const chat = chatOf(tabId)
  if (list.some(item => item.chat === chat)) write(list.map(item => item.chat === chat ? { ...item, back: true } : item))
}

/** A message of an earlier page is on its way again and the host has not answered yet. */
export const settlingSends = (tabId: string): boolean => settling.has(tabId)

/** Settles what the pages before this one could not learn the fate of. */
export function settleSends(bridge: KaminBridgeApi, tabId: string): void {
  const tab = open(tabId)
  if (!tab) return
  const chat = chatOf(tabId)
  for (const item of read()) {
    if (item.chat !== chat || written.has(item.id) || sending.has(item.id) || item.account !== tab.account) continue
    sending.add(item.id)
    settling.set(tabId, (settling.get(tabId) ?? 0) + 1)
    void settle(bridge, tab, item).catch(error => {
      console.warn('[bridge] a sent message waits for the next page', error)
    }).finally(() => {
      sending.delete(item.id)
      const left = settling.get(tabId)! - 1
      if (left) settling.set(tabId, left)
      else settling.delete(tabId)
    })
  }
}

/** For the chat in front of the person: when it is opened, and when its page is shown again. */
export function settleShownChat(bridge: KaminBridgeApi): void {
  let chat: string | undefined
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
    if (!id || id === chat || !tabs.value.some(tab => tab.id === id)) return
    chat = id
    untracked(now)
  })
  document.addEventListener('visibilitychange', now)
}

async function settle(bridge: KaminBridgeApi, tab: TabInfo, item: Unanswered): Promise<void> {
  const { id, message, draft } = item
  const goesOn = !item.back && !!item.stay && item.stay === tab.connectionAuthority &&
    item.engine === chatEngine(tab.id) && Date.now() - item.at < AT_ONCE_MS
  if (goesOn) bridge.submitText(tab.id, message, id, draft)
  // Answered in order: the host has handled the message before this question.
  const { admitted } = await inv('submission:draft', tab.id, id, 'admission') as { admitted: boolean }
  strike(id)
  if (goesOn || admitted) return
  // The input may still be as it was before Enter: its clearing was lost as well.
  inputDraftPort()?.edit(tab.id, current =>
    returnInto(current, draft, undefined, false).verdict === 'held' ? current : withReturned(current, draft).draft)
}
