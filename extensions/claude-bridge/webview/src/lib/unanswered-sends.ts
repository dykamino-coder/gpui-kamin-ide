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
const checking = new Set<string>()
const settling = new Map<string, number>()
/** Written by this page: a receipt for any other message costs no storage read. */
const written = new Map<string, Unanswered>()
// A private copy is authoritative only if shared storage failed from the start.
const privateOnly = new Set<string>()
const pending = (id: string) => privateOnly.has(id) ? written.get(id) : read().find(row => row.id === id)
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

/** An admission query is in progress. */
export const settlingSends = (tabId: string): boolean => settling.has(tabId)

/** Settles what the pages before this one could not learn the fate of. */
export function settleSends(bridge: KaminBridgeApi, tabId: string): void {
  const tab = open(tabId)
  if (!tab) return
  const chat = chatOf(tabId)
  const waiting = new Map(read().map(item => [item.id, item]))
  for (const item of written.values()) if (!waiting.has(item.id)) waiting.set(item.id, item)
  for (const item of waiting.values()) {
    if (item.chat !== chat || checking.has(item.id) || item.account !== tab.account) continue
    if (written.has(item.id) && written.get(item.id)?.stay === tab.connectionAuthority) continue
    checking.add(item.id)
    settling.set(tabId, (settling.get(tabId) ?? 0) + 1)
    void settle(tab, item).catch(error => {
      if (!sameDestination(tab, item) || !pending(item.id)) return
      status(tab.id, item, error === waitingForInput ? 'returning' : 'unknown')
      checkAgain(bridge)
    }).finally(() => {
      checking.delete(item.id)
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
const waitingForInput = new Error('Draft not ready')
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

async function settle(tab: TabInfo, item: Unanswered): Promise<void> {
  const { id, draft } = item
  const answer = await inv('submission:draft', tab.id, id, 'admission') as { admitted?: unknown } | null
  if (!sameDestination(tab, item)) return
  if (typeof answer?.admitted !== 'boolean') throw new Error('Message admission is unknown')
  if (answer.admitted) {
    status(tab.id, item, 'admitted')
    written.delete(id)
    if (!privateOnly.delete(id)) strike(id)
    return
  }
  const restore = async () => {
    if (!sameDestination(tab, item)) return
    const record = pending(id)
    if (!record) {
      // Another view already took it back. Drop only our optimistic row.
      if (written.has(id)) receiveSubmission(tab.id, { id, state: 'cancelled' })
      return
    }
    const port = inputDraftPort()
    if (!port) throw waitingForInput
    let applied = false
    const editing = port.edit(tab.id, current => {
      // The initial read can finish after this tab was closed or rebound.
      if (!sameDestination(tab, item) || !pending(id) || port.ready?.(tab.id) === false) return current
      applied = true
      return returnInto(current, draft, undefined, false).verdict === 'held' ? current : withReturned(current, draft).draft
    })
    if (editing) await editing
    if (!applied) throw waitingForInput
    written.delete(id)
    if (!privateOnly.delete(id)) strike(id)
    if (!sameDestination(tab, item)) return
    const why = record.back ? 'You pressed Escape.' : 'The host did not accept it. Press Enter to send.'
    receiveSubmission(tab.id, { id, state: 'cancelled', warning: why })
    if (typeof window !== 'undefined') showToast({ type: 'info', title: 'Message returned to the input', message: why })
  }
  // Ordinary and Zen pages can recover concurrently. Only one may edit the
  // shared draft. A closed document releases the lock without consuming it.
  if (globalThis.navigator?.locks) await navigator.locks.request('kbridge.return.' + id, restore)
  else await restore()
}
