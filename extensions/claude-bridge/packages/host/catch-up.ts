// What a view that missed frames gets back, composed once for both hosts. The
// browser host's page asks for it (workspace:sync, a tab's refill); KaminIDE
// sends it when a hidden webview is shown again or a panel reloads. The parts
// differ by trigger, their order and their frames do not. Everything goes
// through the host's per-view queue, so live frames wait behind it.
import { rowOwnersNeeded, spentReceipt, type SubmissionUpdate } from '@kamin/bridge-submissions'
import { entryFrames } from './view-outbox'
import type { DeliveryScope, HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import { pageEventFrame, type PageEventFrame } from '@kamin/bridge-contracts/page-events'
import type { StandingQuestion } from '@kamin/bridge-contracts/api-prompts'
import type { TabManager } from './main/tab-manager'
import type { Missed } from './view-frames'

type Send = (channel: string, ...args: unknown[]) => void
type Event = PageEventFrame

export interface CatchUpHost<View = never> {
  getTabManager(): Pick<TabManager, 'tabListSnapshot' | 'activeSwitch' | 'getConnection'>
  catchUpSink(views: View[], syncId?: number): Send
  needsTranscript?(view: View): boolean
  takeMissed?(views: readonly View[]): Missed
  catchUpFrames?(scope?: DeliveryScope): Array<{ channel: string; args: unknown[] }>
  openQuestions?(): Array<{ channel: string; args: unknown[] }>
  standingQuestions?(): StandingQuestion[] | undefined
  /** Which messages that are over the pages still wait for; undefined: an older
   *  page is told of every one. */
  waitedFor?(views: readonly View[]): ((tabId: string, id: string) => boolean) | undefined
}

export interface CatchUpParts {
  /** The browser's whole-page sync: bracketed by snapshot-start/end, which
   *  carry the active tab and the open set's recovery report. */
  bracket?: { recovery: unknown; syncId?: number }
  /** The tab list with its revision. */
  list?: boolean
  /** The last tab switch again, with its own sequence number. */
  switched?: boolean
  /** One tab's transcript: the view's window of the latest records (a page
   *  that keeps only what it shows), or the connection's full replay (a view
   *  that kept its history and missed only the tail). */
  transcript?: { tabId: string; source: 'window' | 'replay'; mirrorPainted?: boolean; opening?: boolean }
  /** Every message's delivery state, the latest chat state and the open
   *  question cards. With `shown`, a page that shows one chat: the receipts of
   *  the other chats come when they are shown (`receipts`). */
  delivery?: boolean | { shown: string }
  /** One chat's receipts, for a page that shows that chat now. */
  receipts?: string
}

type Frame = { channel: string; args: unknown[] }

/** A message's receipt and the chat it belongs to; undefined for any other frame. */
function receiptChat(frame: Frame): unknown {
  const receipt = frame.args[1] as { id?: unknown } | null | undefined
  return frame.channel === 'session:submission' && typeof receipt?.id === 'string' ? frame.args[0] : undefined
}

/** The receipts of `frames` a page has a use for: a message that is over and
 *  adds nothing to its row goes only to a page that still waits for it, or
 *  with one the page settles by its text (the rows of the others are taken). */
function* usedReceipts(frames: readonly Frame[], waitedFor: (tabId: string, id: string) => boolean): Generator<Frame> {
  const chats = new Map<unknown, SubmissionUpdate[]>()
  for (const frame of frames) {
    const chat = receiptChat(frame)
    if (chat === undefined) continue
    const receipts = chats.get(chat)
    if (receipts) receipts.push(frame.args[1] as SubmissionUpdate)
    else chats.set(chat, [frame.args[1] as SubmissionUpdate])
  }
  const claimed = new Set([...chats].filter(([, receipts]) => rowOwnersNeeded(receipts)).map(([chat]) => chat))
  for (const frame of frames) {
    const chat = receiptChat(frame)
    const receipt = frame.args[1] as SubmissionUpdate
    if (chat === undefined || !spentReceipt(receipt) || (receipt.uuid && claimed.has(chat)) ||
        waitedFor(chat as string, receipt.id)) yield frame
  }
}

/** A KaminIDE view that missed frames: the tab list, the last switch, the
 *  shown chat's history and only that chat's receipts, with the questions and
 *  chat states still waiting. Another chat's receipts come when it is shown
 *  (its replay request); a resync carrying every chat's receipts was what kept
 *  a slow page from ever catching up. */
export function resyncParts(tabId: string | null | undefined): CatchUpParts {
  return { list: true, switched: true, delivery: { shown: tabId ?? '' },
    ...(tabId ? { transcript: { tabId, source: 'replay' as const } } : {}) }
}

/** `send`: where the frames go instead of the host's catch-up sink (a resync
 *  whose frames are judged together). */
export function catchUp<View>(host: CatchUpHost<View>, views: readonly View[], parts: CatchUpParts, sink?: Send): void {
  const tabs = host.getTabManager()
  const send = sink ?? host.catchUpSink(views as View[], parts.bracket?.syncId)
  const list = parts.list || parts.bracket ? tabs.tabListSnapshot() : undefined
  if (parts.bracket) send('workspace:snapshot-start', list!.tabs, tabs.activeSwitch().tabId, parts.bracket.recovery)
  if (list) send('tab:list-changed', list.tabs, list.revision, list.generation)
  if (parts.switched) {
    const { tabId, seq, generation, receipt } = tabs.activeSwitch()
    send('tab:switched', tabId, seq, generation, ...(receipt ? [receipt] : []))
  }
  // The server holds the text: the page asks for the consoles it draws.
  const missed = host.takeMissed?.(views)
  if (missed?.consoles.length) send('pty-missed', missed.consoles)
  const transcript = parts.transcript && (!host.needsTranscript || views.some(view => host.needsTranscript?.(view)))
    ? parts.transcript : undefined
  // Of the others the page has old rows: it asks for one when it shows it.
  const behind = missed?.rows.filter(tabId => tabId !== transcript?.tabId) ?? []
  if (behind.length) send('jsonl-missed', behind)
  if (transcript?.source === 'replay') {
    tabs.getConnection(transcript.tabId)?.replayJsonlToRenderer({ to: send, mirrorPainted: transcript.mirrorPainted, ...(transcript.opening && { opening: true }) })
  }
  else if (transcript) for (const frame of windowFrames(tabs, transcript.tabId)) send(frame.channel, ...frame.args)
  if (parts.delivery || parts.receipts) {
    const shown = typeof parts.delivery === 'object' ? parts.delivery.shown : undefined
    const scope = typeof parts.delivery === 'object' ? parts.delivery
      : !parts.delivery && parts.receipts ? { receipts: parts.receipts } : undefined
    const frames = (host.catchUpFrames?.(scope) ?? host.openQuestions?.() ?? []).filter(frame => {
      const chat = receiptChat(frame)
      return parts.delivery ? chat === undefined || shown === undefined || chat === shown : chat === parts.receipts
    })
    const waitedFor = host.waitedFor?.(views)
    for (const frame of waitedFor ? usedReceipts(frames, waitedFor) : frames) send(frame.channel, ...frame.args)
  }
  // The receipt of a card may have passed the page by. The bracket of a browser says the same.
  const standing = parts.delivery && !parts.bracket ? host.standingQuestions?.() : undefined
  if (standing) send('questions:standing', standing)
  if (parts.bracket) send('workspace:snapshot-end')
}

/** A tab's latest records as the connection holds them, captured now. */
function* windowFrames(tabs: Pick<TabManager, 'getConnection'>, id: string): Generator<Event> {
  const state = tabs.getConnection(id)?.getViewSnapshot()
  const event = pageEventFrame
  yield event('jsonl-status', id, { status: 'watching', replayComplete: false })
  // Sliced by count and serialized size, as every snapshot is.
  const slices = (entries: readonly unknown[], frame: (slice: unknown[]) => Event) =>
    entryFrames(entries, frame as (slice: unknown[]) => HostFrame) as Generator<Event>
  yield* slices(state?.entries ?? [], slice => event('jsonl-entries', id, slice))
  for (const slot of state?.subagents ?? []) {
    yield* slices(slot.entries, slice => event('jsonl-subagent-entries', id, slot.agentName, slice, slot.agentId))
  }
  if (state?.boundaries) yield event('jsonl:boundaries-result', id, state.boundaries)
  yield event('jsonl-status', id, state?.status ?? { status: 'watching', replayComplete: true, unknownTab: true })
  for (const entry of state?.streams ?? []) yield event('streaming-entry', id, entry)
}
