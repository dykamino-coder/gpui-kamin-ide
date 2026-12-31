// Keep an unanswered Enter until admission is known. A replacement
// asks the journal, never the agent. Only a new Enter can send again.
import { effect, untracked } from '@preact/signals'
import { returnInto, withReturned } from '@kamin/bridge-submissions'
import type { AgentEngine, KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { chatEngine } from '../signals/engine-switch'
import { activeTabId, tabs } from '../signals/tabs'
import { receiveSubmission, submissions, type Submission } from '../signals/submissions'
import { showToast } from '../signals/toasts'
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
const KEY = 'kbridge.unanswered', KEPT = 64, CHECK_AGAIN_MS = 5_000
const settling = new Set<string>()
/** Written by this page: a receipt for any other message costs no storage read. */
const written = new Map<string, Unanswered>()
// A private copy is authoritative only if shared storage failed from the start.
const privateOnly = new Set<string>()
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
  // A full cache must not let the old frame run on a different host.
  if (!write([...read(), item])) privateOnly.add(id)
  return tab
}

/** The host has spoken about it, or it never left. */
export function sendAnswered(id: string): void {
  if (written.delete(id) && !privateOnly.delete(id)) strike(id)
}

/** Escape takes back what waits: a page that ends now must not send it later. */
export function takeBackSends(tabId: string): void {
  const list = read()
  if (!list.length && !written.size) return
  const chat = chatOf(tabId)
  for (const item of written.values()) if (item.chat === chat) item.back = true
  if (list.some(item => item.chat === chat)) write(list.map(item => item.chat === chat ? { ...item, back: true } : item))
}

/** This document still awaits a receipt, possibly with the only copy. */
export const hasUnansweredSend = (): boolean => written.size > 0

/** An admission query is in progress. */
export const settlingSends = (tabId: string): boolean => settling.has(tabId)

/** Settles what the pages before this one could not learn the fate of. */
export function settleSends(bridge: KaminBridgeApi, tabId: string): void {
  const tab = open(tabId)
  if (!tab?.connectionAuthority || settling.has(tabId)) return
  const chat = chatOf(tabId)
  const waiting = new Map(read().map(item => [item.id, item]))
  for (const item of written.values()) if (!waiting.has(item.id)) waiting.set(item.id, item)
  // A query in another view can leave a local placeholder after the sender
  // received a receipt or took the message back. It isn't a final receipt.
  const rows = submissions.peek().get(tabId)
  const kept = rows?.filter(row => !row.unanswered || row.state !== 'uncertain' || waiting.has(row.id))
  if (kept && kept.length !== rows?.length) submissions.value = new Map(submissions.peek()).set(tabId, kept)

  const items = [...waiting.values()].filter(item => item.chat === chat && item.account === tab.account && item.stay)
  if (!items.length) return
  settling.add(tabId)
  void settle(bridge, tab, items).finally(() => {
    settling.delete(tabId)
    // A replacement may have arrived during this check.
    if (open(tabId) && !sameDestination(tab, items[0]!)) settleSends(bridge, tabId)
  })
}

/** For the chat in front of the person: when it is opened, and when its page is shown again. */
export function settleShownChat(bridge: KaminBridgeApi): void {
  let chat: string | undefined
  let address: string | undefined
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
    const next = tab && JSON.stringify([tab.connectionAuthority, tab.chatKey, tab.account])
    if (id === chat && address === next) return
    chat = id ?? undefined
    address = next
    untracked(now)
  })
  document.addEventListener('visibilitychange', now)
}

let timer: ReturnType<typeof setTimeout> | undefined
function checkAgain(bridge: KaminBridgeApi): void {
  if (timer || typeof document === 'undefined') return
  timer = setTimeout(() => {
    timer = undefined
    const tab = activeTabId.peek()
    if (tab && !document.hidden) settleSends(bridge, tab)
  }, CHECK_AGAIN_MS)
}

function sameDestination(tab: TabInfo, item: Unanswered): boolean {
  const now = open(tab.id)
  return !!now && now.connectionAuthority === tab.connectionAuthority &&
    now.account === item.account && chatOf(tab.id) === item.chat
}

// Local status only. A real receipt would clear the recovery record.
function status(tab: string, item: Unanswered, result: 'admitted' | 'unknown' | 'returning'): void {
  const admitted = result === 'admitted'
  const rows = submissions.peek().get(tab) ?? []
  const previous = rows.find(row => row.id === item.id)
  if (previous && !previous.unanswered || admitted && !previous) return
  const row: Submission = {
    text: item.draft.text, timestamp: new Date(item.at || Date.now()).toISOString(), ...previous, id: item.id,
    state: admitted ? 'queued' : 'uncertain', unanswered: !admitted,
    warning: admitted ? undefined : result === 'returning' ? 'Not sent. Waiting to put the message back in the input.'
      : 'Delivery is unknown. Checking again. This message will not be sent automatically.',
  }
  const next = previous ? rows.map(old => old === previous ? row : old) : [...rows, row]
  submissions.value = new Map(submissions.peek()).set(tab, next)
}

async function settle(bridge: KaminBridgeApi, tab: TabInfo, items: Unanswered[]): Promise<void> {
  // Ask concurrently, then use send order, regardless of the order of replies.
  const answers = await Promise.all(items.map(async item => {
    try {
      const reply = await inv('submission:draft', tab.id, item.id, 'native-admission', item.stay, item.tab)
      if (reply === 'pending' || reply === 'received' || reply === 'not-received') return reply
    } catch { /* No answer is not a refusal. */ }
    return undefined
  }))
  if (!sameDestination(tab, items[0]!)) return
  const missing: Unanswered[] = []
  // A later batch goes in front of this one. Hold older messages behind an
  // unknown answer until their place in the input is certain.
  let blocked = false
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (answers[i] === 'pending') continue
    if (answers[i] === 'received') {
      status(tab.id, item, 'admitted')
      forget(item.id)
    } else if (answers[i] === undefined || blocked) {
      blocked = true
      status(tab.id, item, answers[i] === undefined ? 'unknown' : 'returning')
      checkAgain(bridge)
    } else missing.push(item)
  }
  if (!missing.length) return
  const restore = () => putBack(tab, missing)
  try {
    // Both views share the same draft, so claim the whole group together.
    if (globalThis.navigator?.locks) await navigator.locks.request('kbridge.return.' + missing[0]!.chat, restore)
    else await restore()
  } catch {
    if (!sameDestination(tab, missing[0]!)) return
    for (const item of missing) status(tab.id, item, 'returning')
    checkAgain(bridge)
  }
}

function forget(id: string): void {
  written.delete(id)
  if (!privateOnly.delete(id)) strike(id)
}

async function putBack(tab: TabInfo, newestFirst: Unanswered[]): Promise<void> {
  const same = () => sameDestination(tab, newestFirst[0]!)
  if (!same()) return
  const live = new Map(read().map(row => [row.id, row]))
  const records: Unanswered[] = []
  for (const { id } of newestFirst) {
    const record = privateOnly.has(id) ? written.get(id) : live.get(id)
    if (record) records.push(record)
    else if (written.has(id)) receiveSubmission(tab.id, { id, state: 'cancelled' })
  }
  if (!records.length) return
  const port = inputDraftPort()
  if (!port) throw new Error('No composer yet')
  let applied = false
  const editing = port.edit(tab.id, current => {
    // The tab may have gone away or received a receipt during its first read.
    if (!same() || port.ready?.(tab.id) === false) return current
    const pending = new Set(read().map(row => row.id))
    if (records.some(row => !pending.has(row.id) && !privateOnly.has(row.id))) return current
    applied = true
    for (const [index, { draft }] of records.entries()) {
      if (!index && returnInto(current, draft, undefined, false).verdict === 'held') continue
      current = withReturned(current, draft).draft
    }
    return current
  })
  if (editing) await editing
  if (!applied) throw new Error('Draft not ready')
  const why = records.every(row => row.back) ? 'You pressed Escape.' : 'The host did not accept the text. Press Enter to send.'
  for (const { id } of records) {
    forget(id)
    if (same()) receiveSubmission(tab.id, { id, state: 'cancelled', warning: why })
  }
  if (same() && typeof window !== 'undefined') showToast({ type: 'info', title: 'Text returned to the input', message: why })
}
