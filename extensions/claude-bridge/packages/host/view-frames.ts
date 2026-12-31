// Frames a view does not need: console output it does not draw, and a chat
// state it already holds.
//
// One two-word Haiku turn sent 62 frames to the KaminIDE chat page (live
// 11.12): 25 console frames, which no chat page draws (only the Console panel
// mounts a terminal; the chat reads the output only for the prompt-glyph guess
// of a CLI without hooks), and 13 submission plus 7 activity frames, most of
// them the same capability and the same hook state again, because the server
// restates both on every change of the CLI's state. The console output arrives
// about every 100 ms, so batching it per frame would merge almost nothing.
//
// A state frame is skipped only when the view was last given the very same
// state of that chat and nothing since could have changed what the page made
// of it: a frame of another kind for that chat, a message from the page (a
// send sets the prompt busy on the page), a refused or withheld delivery, a
// hidden or caught-up view all start the view's record over, so the next state
// frame goes to it again. A catch-up carries the latest state of every chat.

import { spentReceipt, type SubmissionUpdate } from '@kamin/bridge-submissions'
import type { WorkspaceDraftWireState } from '@kamin/bridge-contracts/workspace-draft'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'

/** Console output: the frames only a view drawing a console needs. */
export const CONSOLE_OUTPUT = 'pty-output'
/** Tells a view of the chats whose console output it was not given. */
const CONSOLE_MISSED = 'pty-missed'
/** Tells a view of the chats whose rows it was not given. */
export const ROWS_MISSED = 'jsonl-missed'

/** What a view draws of a conversation. The chats of a page miss it one by one,
 *  so each page has its own record: one for all pages said that a chat was
 *  whole because another page had drawn it. */
const ROWS = new Set([
  'jsonl-display', 'jsonl-entries', 'jsonl-subagent-entries', 'jsonl-status', 'streaming-entry', 'streaming-delta', 'streaming-status',
])

/** The chats a view was not given everything of. */
export interface Missed { consoles: string[]; rows: string[] }

const DRAFT_STATE = 'workspace:draft:state'
const TOKEN_STATE = 'config-ready'

/** Frames of a chat that leave its activity and capability as the page holds
 *  them: transcript, stream, console output and usage. */
const NEUTRAL = new Set([
  'pty-output', 'streaming-entry', 'streaming-delta', 'streaming-status', 'jsonl-display', 'jsonl-entries',
  'jsonl-subagent-entries', 'jsonl-status', 'jsonl:boundaries-result', 'jsonl:older-page', 'session:usage',
  'session:cost',
])

/** The fields of a capability statement; one with any other field (`known`,
 *  a state) is a receipt or a snapshot and always goes. */
const CAPABILITY_FIELDS = new Set(['type', 'sessionId', 'id', 'capable', 'retryable'])

type Kind = 'activity' | 'capability'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** The receipt of one message and its chat. */
function receiptOf({ channel, args }: { channel?: unknown; args?: unknown }): { tabId: string; receipt: SubmissionUpdate } | undefined {
  if (channel !== 'session:submission' || !Array.isArray(args) || typeof args[0] !== 'string') return undefined
  const receipt = args[1] as SubmissionUpdate | undefined
  return receipt?.id ? { tabId: args[0], receipt } : undefined
}

/** Which restatable state a frame carries, if any. */
export function stateKind(channel: string, payload: unknown): Kind | undefined {
  const p = record(payload)
  if (!p) return undefined
  // Only the hooks' state: the terminal-title fallback depends on when it comes.
  if (channel === 'session:activity') return p.hookDriven === true ? 'activity' : undefined
  if (channel !== 'session:submission' || p.id !== '' || typeof p.capable !== 'boolean') return undefined
  return Object.keys(p).every(key => CAPABILITY_FIELDS.has(key)) ? 'capability' : undefined
}

export class ViewFrames<V extends object> {
  /** Per view and chat, the state frames it was last given. */
  private held = new WeakMap<V, Map<string, Map<Kind, string>>>()
  /** Chats whose CLI reports its state by hooks: their pages ignore console output. */
  private hooked = new Set<string>()

  /** Per view, the chats it was not given the console output or the rows of. */
  private missed = new WeakMap<V, Record<keyof Missed, Set<string>>>()

  /** Per view, the newest states it was not given: the draft of each chat, and
   *  whether there is a token (under its channel). */
  private states = new WeakMap<V, Map<string, HostFrame>>()

  /** Per view and chat, the messages it was told of and has not heard the end of. */
  private waiting = new WeakMap<V, Map<string, Set<string>>>()

  /** `view` shows this message as on its way: a catch-up says how it ended. */
  waitsFor(view: V, tabId: string, id: string): void {
    let chats = this.waiting.get(view)
    if (!chats) this.waiting.set(view, chats = new Map())
    const ids = chats.get(tabId)
    if (ids) ids.add(id)
    else chats.set(tabId, new Set([id]))
  }

  /** Whether `view` waits for the end of this message, or of any of the chat. */
  waits(view: V, tabId: string | null | undefined, id?: string): boolean {
    const ids = tabId ? this.waiting.get(view)?.get(tabId) : undefined
    return !!ids && (id === undefined || ids.has(id))
  }

  /** `view` is told of a message, or missed a word of it. The host can settle it
   *  in silence later, so only a last word the view has taken ends the wait. */
  tells<F extends { channel?: unknown; args?: unknown }>(view: V, frame: F): F {
    const told = receiptOf(frame)
    if (told) this.waitsFor(view, told.tabId, told.receipt.id)
    return frame
  }

  took(view: V, frame: { channel?: unknown; args?: unknown }): void {
    const told = receiptOf(frame)
    if (!told || !spentReceipt(told.receipt)) return
    const chats = this.waiting.get(view), ids = chats?.get(told.tabId)
    if (ids?.delete(told.receipt.id) && !ids.size) chats!.delete(told.tabId)
  }

  forgetChat(view: V, tabId: unknown): void {
    if (typeof tabId !== 'string') return
    this.held.get(view)?.delete(tabId)
    this.waiting.get(view)?.delete(tabId)
    this.states.get(view)?.delete(tabId)
    const missed = this.missed.get(view)
    missed?.rows.delete(tabId)
    missed?.consoles.delete(tabId)
  }

  /** `view` did not get this frame. Lost console output and rows are not sent
   *  again from here: the view is told, and asks for the chats it draws. */
  miss(view: V, frame: { channel?: unknown; args?: unknown }): void {
    const { channel, args } = frame
    this.tells(view, frame)
    if (channel === TOKEN_STATE) this.missState(view, TOKEN_STATE, { kind: 'event', channel, args } as HostFrame)
    if (channel === DRAFT_STATE && Array.isArray(args) && typeof args[0] === 'string') this.missDraft(view, args[0], args[1])
    if (!Array.isArray(args)) return
    const rows = channel === ROWS_MISSED || ROWS.has(channel as string)
    if (!rows && channel !== CONSOLE_OUTPUT && channel !== CONSOLE_MISSED) return
    const tabs: unknown[] = channel === ROWS_MISSED || channel === CONSOLE_MISSED ? args[0] : args.slice(0, 1)
    let missed = this.missed.get(view)
    if (!missed) this.missed.set(view, missed = { consoles: new Set(), rows: new Set() })
    for (const tabId of tabs) if (typeof tabId === 'string') missed[rows ? 'rows' : 'consoles'].add(tabId)
  }

  /** Only the text is kept: a page reads other attachments by their manifest. */
  private missDraft(view: V, tabId: string, state: WorkspaceDraftWireState): void {
    const { value: { text }, ...rest } = state
    this.missState(view, tabId, { kind: 'event', channel: DRAFT_STATE, args: [tabId, { ...rest, value: { text } }] } as HostFrame)
  }

  private missState(view: V, key: string, frame: HostFrame): void {
    const states = this.states.get(view)
    if (states) states.set(key, frame)
    else this.states.set(view, new Map([[key, frame]]))
  }

  /** The states that changed while `view` was hidden, once. Without the draft the
   *  person goes on from an old text, and the two texts are in conflict. The page
   *  also hears which chats it has old rows of, before it shows one of them as
   *  whole; `due`: a catch-up follows and brings the chat it shows. */
  takeStates(view: V, due = false): HostFrame[] {
    const states = [...this.states.get(view)?.values() ?? []]
    this.states.delete(view)
    const rows = [...this.missed.get(view)?.rows ?? []]
    if (rows.length) states.push({ kind: 'event', channel: ROWS_MISSED, args: [rows, due] } as HostFrame)
    return states
  }

  /** The chats `views` missed something of, once. */
  takeMissed(views: readonly V[]): Missed {
    const missed = views.map(view => this.missed.get(view))
    for (const view of views) this.missed.delete(view)
    const all = (kind: keyof Missed) => [...new Set(missed.flatMap(of => [...of?.[kind] ?? []]))]
    return { consoles: all('consoles'), rows: all('rows') }
  }

  /** What a frame says about its chat, before it goes to any view. */
  observe(channel: string, args: readonly unknown[]): void {
    const tabId = args[0]
    if (typeof tabId !== 'string') return
    const payload = record(args[1])
    if (channel === 'session:activity' && payload?.hookDriven === true) this.hooked.add(tabId)
    // As the page does: a new process or a closed chat starts on the terminal again.
    else if (channel === 'pty-exit' || channel === 'tab:closed' || (channel === 'session-restarted' && payload?.inPlace !== true)) {
      this.hooked.delete(tabId)
    }
  }

  /** Whether a view that draws no console needs this chat's output: only a
   *  chat without hooks, whose page still guesses the prompt from it. */
  outputNeeded(tabId: unknown): boolean {
    return typeof tabId !== 'string' || !this.hooked.has(tabId)
  }

  /** Whether `view` must be given this frame; records the state it is given. */
  admit(view: V, channel: string, args: readonly unknown[]): boolean {
    const tabId = args[0]
    if (typeof tabId !== 'string') {
      // A tab list or a workspace snapshot can drop or reset any chat.
      if (channel.startsWith('tab:') || channel.startsWith('workspace:')) this.forget(view)
      return true
    }
    const kind = stateKind(channel, args[1])
    const chats = this.held.get(view)
    if (!kind) {
      if (NEUTRAL.has(channel)) return true
      const held = chats?.get(tabId)
      // A receipt can make the prompt ready on the page; the capability stays.
      if (channel === 'session:submission' || channel === 'session:activity') held?.delete('activity')
      else chats?.delete(tabId)
      return true
    }
    let byChat = chats
    if (!byChat) this.held.set(view, byChat = new Map())
    let held = byChat.get(tabId)
    if (!held) byChat.set(tabId, held = new Map())
    const value = JSON.stringify(args.slice(1))
    if (held.get(kind) === value) return false
    held.set(kind, value)
    return true
  }

  /** The view may hold anything now: its next state frames all go. */
  forget(view: V): void {
    this.held.delete(view)
  }
}
