// Completion receipts for slash commands the terminal delivers on purpose.
// `/resume`, `/clear` and `/compact` leave no row in the transcript the client
// watches (a resume writes nothing at all, a clear and a compact start another
// file), so a queue item for them can never be matched by text. The CLI's
// SessionStart hook is the correlated signal: its source names what ran and
// its session_id names the conversation it now runs.
import type { PtySession } from '../types/pty'
import { publishSubmission } from './submission-receipts'
import { parseTerminalCommand } from '../../shared/terminal-command'
import { engineDriver } from './engine-drivers'
import type { InputSurface } from './terminal-input-screen'
import { runObservedLifecycle } from '../hooks/bridge-lifecycle'

/** `rewind`: only a driver that declares it settles it (driverSettles). */
type SessionStartSource = 'resume' | 'clear' | 'compact' | 'rewind'
export type TerminalCommandOutcome =
  | { committed: true }
  | { rejected: true; warning: string }
  | { cancelled: true }
  | { state: 'uncertain'; warning: string }

export interface PendingCommand {
  id: string
  text: string
  source: SessionStartSource
  /** Conversation the command asked for; undefined accepts any (picker, search). */
  target?: string
  createdAt: number
  deliveredAt: number
  /** Immutable input owner immediately before this request's native Enter. */
  inputBoundary?: InputSurface
  /** Picker closed; the next turn may run, but only its history can confirm it. */
  awaitingHistory?: boolean
  /** Owning queue stores and publishes the final receipt, including replay. */
  onSettled?: (outcome: TerminalCommandOutcome) => void
  onProgress?: (warning: string) => void
  outcome?: TerminalCommandOutcome
}

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_PENDING = 32
const MAX_SETTLED = 32

const pending = new WeakMap<PtySession, PendingCommand[]>()
const settled = new WeakMap<PtySession, Record<string, unknown>[]>()
/** A session observer serializes delivery until its completion/refusal arrives. */
const delivered = new WeakMap<PtySession, (command: PendingCommand) => void>()
const observers = new WeakSet<PtySession>()
const admission = new WeakMap<PtySession, (source: SessionStartSource) => string | undefined>()
const textDelivered = new WeakMap<PtySession, () => void>()

export function driverNavigation(
  session: PtySession,
  check: (source: SessionStartSource) => string | undefined,
  onText?: () => void,
): void {
  admission.set(session, check)
  if (onText) textDelivered.set(session, onText)
}

export function terminalCommandAdmission(session: PtySession, text: string): string | undefined {
  const command = sessionStartCommand(text, session)
  return command && admission.get(session)?.(command.source)
}

export function terminalTextDelivered(session: PtySession): void {
  textDelivered.get(session)?.()
}

export function terminalCommandProgress(session: PtySession, id: string, warning: string, allowText = false): void {
  const item = pending.get(session)?.find((item) => item.id === id)
  if (!item) return
  item.awaitingHistory = allowText
  item.onProgress?.(warning)
}

/** A driver that observes the native command's completion or cancellation. */
export function driverSettles(session: PtySession, onDelivered?: (command: PendingCommand) => void): void {
  observers.add(session)
  if (onDelivered) delivered.set(session, onDelivered)
}

/** Which SessionStart source completes this command text, if any. */
export function sessionStartCommand(
  text: string,
  session?: PtySession,
): { source: SessionStartSource; target?: string } | undefined {
  const match = parseTerminalCommand(text)
  const name = match?.name ?? ''
  const driver = engineDriver(session?.engine ?? 'claude')
  const commands = driver.terminalCommands
  const source = match && commands && Object.hasOwn(commands, name) ? commands[name] : undefined
  if (!match || !source) return undefined
  // The CLI reads the command line only; a context block may follow it.
  const arg = match.argument
  if (!arg && driver.terminalCommandRequiresArgument?.includes(name)) return undefined
  // A resume by title or search term cannot be checked against the id.
  return source === 'resume' && CONVERSATION_ID.test(arg) ? { source, target: arg.toLowerCase() } : { source }
}

/** Remember a terminal-delivered command whose completion SessionStart reports. */
export function trackTerminalCommand(
  session: PtySession,
  id: string,
  text: string,
  createdAt: number,
  onSettled?: (outcome: TerminalCommandOutcome) => void,
  onProgress?: (warning: string) => void,
  inputBoundary?: InputSurface,
): void {
  const command = sessionStartCommand(text, session)
  if (!command) return
  const list = pending.get(session) ?? []
  if (list.some((item) => item.id === id)) return
  list.push({ id, text, createdAt, deliveredAt: Date.now(), onSettled, onProgress, inputBoundary, ...command })
  if (list.length > MAX_PENDING) list.shift()
  pending.set(session, list)
  delivered.get(session)?.(list[list.length - 1]!)
  // The chat's /compact reached the CLI: PreCompact (manual), before the CLI
  // compacts. A CLI with its own PreCompact runs it itself (no Bridge hook).
  if (command.source === 'compact') void runObservedLifecycle(session, { event: 'PreCompact', trigger: 'manual' })
}

/** The command never reached the CLI (its delivery was dropped). */
export function untrackTerminalCommand(session: PtySession, id: string): void {
  const list = pending.get(session)
  const index = list?.findIndex((item) => item.id === id) ?? -1
  if (index >= 0) list!.splice(index, 1)
}

/** Only one command may own the driver's completion/refusal observer. */
export function hasPendingTerminalCommand(session: PtySession): boolean {
  return observers.has(session) && !!pending.get(session)?.some((item) => !item.awaitingHistory)
}

/** A native selection may fill the prompt without changing history yet. */
export function awaitTerminalCommandHistory(
  session: PtySession,
  source: SessionStartSource,
  conversationId?: string,
  commandId?: string,
): void {
  const item = [...(pending.get(session) ?? [])]
    .reverse()
    .find((item) => item.source === source && !item.awaitingHistory && (!commandId || item.id === commandId))
  if (!item) return
  if (conversationId) item.target = conversationId.toLowerCase()
  item.awaitingHistory = true
}

/** Only the selected conversation's history completes a history selection.
 * Drivers observe unchanged native picker outcomes separately. */
export function settleTerminalCommandHistory(
  session: PtySession,
  source: SessionStartSource,
  conversationId: string,
): boolean {
  const item = [...(pending.get(session) ?? [])]
    .reverse()
    .find((item) => item.source === source && item.awaitingHistory && item.target === conversationId.toLowerCase())
  if (!item) return false
  finish(session, item, { committed: true })
  return true
}

/** SessionStart from this session's CLI: settle the newest preceding matching delivery.
 *  True when one was settled. */
export function settleTerminalCommand(
  session: PtySession,
  source: unknown,
  conversationId: unknown,
  eventAt = Date.now(),
  commandId?: string,
): boolean {
  const list = pending.get(session)
  if (!list?.length || typeof source !== 'string') return false
  const id = typeof conversationId === 'string' ? conversationId.toLowerCase() : ''
  const itemToSettle = [...list]
    .reverse()
    .find(
      (item) =>
        item.deliveredAt <= eventAt &&
        item.source === source &&
        (!commandId || item.id === commandId) &&
        (item.target === undefined || item.target === id),
    )
  const index = itemToSettle ? list.indexOf(itemToSettle) : -1
  if (index < 0) return false
  finish(session, list[index]!, { committed: true })
  return true
}

/** The CLI declined the newest pending command of this kind (agy: "Nothing to
 *  compact yet"): its receipt closes with the reason, and a later completion
 *  of the same kind is not taken for it. True when one was pending. */
export function refuseTerminalCommand(
  session: PtySession,
  source: SessionStartSource,
  reason: string,
  commandId?: string,
): boolean {
  const list = pending.get(session)
  const item = [...(list ?? [])]
    .reverse()
    .find((item) => item.source === source && (commandId === undefined || item.id === commandId))
  const index = item ? list!.indexOf(item) : -1
  if (index < 0) return false
  finish(session, list![index]!, { rejected: true, warning: reason })
  return true
}

/** Dismissing a native picker is final, but neither a commit nor a refusal. */
export function cancelTerminalCommand(session: PtySession, source: SessionStartSource, commandId?: string): boolean {
  const item = [...(pending.get(session) ?? [])]
    .reverse()
    .find((item) => item.source === source && (!commandId || item.id === commandId))
  if (!item) return false
  finish(session, item, { cancelled: true })
  return true
}

/** Retain ownership if durable publication fails, so the driver can retry. */
export function latchTerminalCommandOutcome(session: PtySession, id: string, outcome: TerminalCommandOutcome): void {
  const item = pending.get(session)?.find((item) => item.id === id)
  if (item) item.outcome ??= outcome
}

function finish(session: PtySession, item: PendingCommand, outcome: TerminalCommandOutcome): void {
  outcome = item.outcome ??= outcome
  // Close both ownership records before exposing the final receipt. A failed
  // publication retains this request and its latched outcome for a retry.
  untrackTerminalCommand(session, item.id)
  try {
    if (item.onSettled) item.onSettled(outcome)
    else
      remember(session, {
        type: 'session:submission',
        sessionId: session.id,
        id: item.id,
        text: item.text,
        state: 'committed' in outcome ? 'fallback' : 'cancelled',
        cancelable: false,
        ...outcome,
        createdAt: item.createdAt,
      })
  } catch (error) {
    const list = pending.get(session) ?? []
    if (!list.some((command) => command.id === item.id)) list.push(item)
    pending.set(session, list)
    throw error
  }
}

function remember(session: PtySession, receipt: Record<string, unknown>): void {
  const done = settled.get(session) ?? []
  if (!done.some((item) => item.id === receipt.id)) done.push(receipt)
  if (done.length > MAX_SETTLED) done.shift()
  settled.set(session, done)
  publishSubmission(session, receipt)
}

/** Only fresh CLI reports call this; replaying a cached status must not reject. */
export function terminalCommandPromptReady(session: PtySession): void {
  const sources = engineDriver(session.engine ?? 'claude').terminalCommandPromptFallback ?? []
  for (const item of [...(pending.get(session) ?? [])]) {
    if (sources.includes(item.source))
      refuseTerminalCommand(
        session,
        item.source,
        'The CLI returned to its prompt without completing this command.',
        item.id,
      )
  }
}

export function closeTerminalCommands(session: PtySession): void {
  for (const item of [...(pending.get(session) ?? [])])
    finish(session, item, { state: 'uncertain', warning: 'Session ended before this command completed.' })
  delivered.delete(session)
  observers.delete(session)
  admission.delete(session)
  textDelivered.delete(session)
}

/** Reattach: a client that missed a completion still learns it. */
export function replayTerminalCommandReceipts(session: PtySession): void {
  for (const receipt of settled.get(session) ?? [])
    publishSubmission(session, { ...receipt, sessionId: session.id, snapshot: true })
}
