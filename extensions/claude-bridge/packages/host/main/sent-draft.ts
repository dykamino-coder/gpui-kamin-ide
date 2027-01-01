// An accepted message and the draft it was sent from are one fact. The ledger
// records which draft (its revision and digest) before the send goes on; once
// that is on disk the clear joins the draft queue. A stop between the
// two writes is settled when the chat comes back: the ledger wins, and a
// draft still holding exactly that revision is cleared then. A newer revision
// is the user's next text and stays.
import type { NativeDrafts } from './ipc/drafts'
import { sentSource } from './ipc/sent-source'
import type { Address } from '../submission-address'
import type { NativeSubmissions } from './native-submissions'
import { TypedText, type ConsoleKeys } from './typed-text'

/** A delayed POST can still follow the query from a different view. Only
 * BridgeHost.inbound's own connection stamp can rule out that arrival. */
export async function nativeAdmission(
  submissions: Pick<NativeSubmissions, 'admission'>, authority: (tab: string) => string | undefined,
  tab: string, id: string, stamp: unknown, origin: unknown,
) {
  if (typeof stamp !== 'string' || !stamp || typeof origin !== 'string' || !origin) return null
  const current = authority(tab)
  if (!current) return null
  const live = current === stamp || (origin !== tab && authority(origin) === stamp)
  const answer = await submissions.admission(tab, id)
  return answer.admitted ? 'received' : live ? 'pending' : 'not-received'
}

/** `NativeSubmissions.accept` for a send, clearing the draft it came from. */
export function acceptSent(
  submissions: Pick<NativeSubmissions, 'accept' | 'submissionDraft'> & Partial<Pick<NativeSubmissions, 'delivery' | 'submitMessage'>>,
  drafts: Pick<NativeDrafts, 'sentFrom' | 'clearSent'> & Partial<Pick<NativeDrafts, 'busy' | 'expectSent' | 'forgetSent' | 'returnQueue' | 'sent'>> | undefined,
  channel: string,
  args: unknown[],
  address?: Address,
): boolean | Promise<boolean> {
  const accept = (args: unknown[], draft?: ReturnType<NativeDrafts['sentFrom']>) =>
    submissions.accept({ kind: 'send', channel, args }, draft)
  const tabId = args[0]
  if (typeof tabId === 'string' && (channel === 'pty-submit-text' || channel === 'session:escape')) {
    address ??= submissions.delivery?.capture(tabId, channel === 'pty-submit-text' ? args[4] : undefined)
    if (channel === 'session:escape' && address && !submissions.delivery?.current(tabId, address)) return false
    const pending = drafts?.busy?.(tabId)
    const resume = () => acceptSent(submissions, drafts, channel, args, address)
    if (pending) return pending.then(resume, resume)
  }
  if (channel === 'session:escape' && typeof tabId === 'string') {
    drafts?.forgetSent?.(tabId)
    // Capture original drafts before dismissal can evict their receipts. A
    // second view may still be showing rows the first has already returned.
    if (args[2] === 'restore' && Array.isArray(args[1])) {
      const ids: string[] = []
      const items = []
      for (const id of new Set(args[1])) {
        if (typeof id !== 'string') continue
        const item = submissions.submissionDraft(tabId, id, true)
        if (!item) continue
        ids.push(id)
        items.push(item)
      }
      // Failure leaves the rows retryable. Escape still stops the active turn.
      const restored = items.length ? drafts?.returnQueue?.(tabId, items, ids) : false
      if (restored instanceof Promise)
        return restored.then(ok => {
          if (address && !submissions.delivery?.current(tabId, address)) return false
          return accept([tabId, ok ? ids : []])
        })
      args = [tabId, restored ? ids : []]
    }
  }
  const source =
    channel === 'pty-submit-text' && typeof tabId === 'string' && typeof args[1] === 'string'
      ? sentSource(args[1], args[3])
      : undefined
  // The draft belongs to the chat: it goes also when the chat's engine changed meanwhile.
  const current = () => !address || submissions.delivery?.belongs(tabId as string, address)
  const draft = source && current() ? drafts?.sentFrom(tabId as string, source) : undefined
  const finish = (accepted: boolean) => {
    if (!accepted || !source || !current()) return accepted
    if (typeof args[2] === 'string' && args[2]) drafts?.sent?.(tabId as string, args[2])
    // Reserve the clear before dispatch. Later reads and edits queue behind
    // it, while delivery only needs the durable submission and draft ref.
    if (draft) void drafts?.clearSent(tabId as string, draft)
    else drafts?.expectSent?.(tabId as string, source)
    return true
  }
  if (channel === 'pty-submit-text' && typeof tabId === 'string' && typeof args[1] === 'string' &&
      typeof args[2] === 'string' && submissions.delivery && submissions.submitMessage)
    return submissions.submitMessage(tabId, args[1], args[2],
      { source: args[3], draft, address, accepted: () => finish(true) }).then(() => false)
  const accepted = accept(args, draft)
  return typeof accepted === 'boolean' ? finish(accepted) : accepted.then(finish)
}

/** Files a page's send before it is handled. False when it must not go on: the
 *  same message again, one refused with its text given back, or a second answer
 *  to a question. */
export function fileSend(
  submissions: NativeSubmissions,
  drafts: NativeDrafts | undefined,
  hasChat: (tabId: string) => boolean,
  channel: string,
  args: unknown[],
): boolean | Promise<boolean> {
  // A message for a chat this host does not have can be neither filed nor
  // delivered: it is refused with its text back in the input, never dropped.
  if (channel === 'pty-submit-text' && (typeof args[0] !== 'string' || !hasChat(args[0]))) {
    submissions.refuseForMissingChat(args)
    return false
  }
  const failed = (error: unknown) => {
    console.warn('[bridge] message refused before delivery:', error instanceof Error ? error.message : error)
    return false
  }
  try {
    const delivery = submissions.delivery
    const owned = delivery?.control(channel, args)
    if (owned !== undefined) return owned.then(forward => forward && acceptSent(submissions, drafts, channel, args)).catch(failed)
    const result = acceptSent(submissions, drafts, channel, args)
    return typeof result === 'boolean' ? result : result.catch(failed)
  } catch (error) { return failed(error) }
}

/** A chat bound to its tab gets back its ledger, and the ledger settles the
 *  drafts its accepted messages were sent from. */
export function bindSentDrafts(
  submissions: Pick<NativeSubmissions, 'bound'> & Partial<Pick<NativeSubmissions, 'blocked' | 'recoverBinding' | 'delivery'>>,
  drafts: Pick<NativeDrafts, 'onBound' | 'clearSent'>,
  unavailable?: (tab: string, message: string) => void,
): void {
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  const restored = (tabId: string) => {
    for (const sent of submissions.bound(tabId)) drafts.clearSent(tabId, sent)
    return !submissions.blocked
  }
  const bind = (tabId: string) => {
    const old = pending.get(tabId)
    if (restored(tabId)) {
      clearTimeout(old)
      pending.delete(tabId)
      return
    }
    const route = submissions.delivery?.capture(tabId)
    if (!route || old) return
    unavailable?.(tabId, 'Cannot read saved messages. Retrying before sending.')
    const retry = () => {
      if (!submissions.delivery?.current(tabId, route)) return void pending.delete(tabId)
      if (restored(tabId)) pending.delete(tabId)
      else pending.set(tabId, setTimeout(retry, 2000).unref())
    }
    pending.set(tabId, setTimeout(retry, 1000).unref())
  }
  submissions.recoverBinding = bind
  drafts.onBound(bind)
}

// Match the page contracts, not arbitrary string arguments. A file name,
// token or connector id can happen to be the same string as a tab id.
const tabFirst = new Set([
  'pty-submit-text', 'pty-input', 'pty-resize', 'pty-drawn', 'pty-attach', 'pty-visible', 'session:interrupt', 'session:escape', 'session:stop-dismiss',
  'session:warm', 'session:choose-new', 'session:retry-stored', 'commands:action', 'tab:close', 'tab:switch',
  'tab:disconnect', 'tab:reconnect', 'chat:bound', 'bridge:open-console', 'bridge:regenerate-title',
  'submission-action', 'submission:claim-restores', 'submission:resolve-kept', 'submission:draft',
  'workspace:queue-dismiss', 'workspace:draft:get', 'workspace:draft:update', 'workspace:draft:dismiss', 'open-workspace-location',
  'jsonl:download', 'jsonl:request-replay', 'jsonl:load-older', 'jsonl:boundaries', 'jsonl:load-segment',
  'jsonl:subagent-select', 'toolusage:entries', 'skills:list', 'get-tab-model',
  'change-effort', 'change-model', 'change-permission-mode', 'claude:change-permission-mode',
  'codex:change-collaboration', 'codex:models', 'engine:models', 'agent:set-default-engine',
])

function frameTab(channel: string, args: unknown[]): unknown {
  if (tabFirst.has(channel)) return args[0]
  if (channel === 'notifications:test') return args[1]
  if (channel === 'permission-response' || channel === 'ask-user-response') return args[2]
  if (channel === 'elicitation-response') return args[3]
  if (channel === 'pty:spawn') return (args[0] as { tabId?: string } | undefined)?.tabId
}

/** One ordering point for all pages. Only a submission awaiting storage
 * blocks the chat. Start ordinary handlers in order without waiting for
 * their replies (a handler itself may need more input from the page). */
export class SubmissionOrder {
  private readonly pending = new Map<string, Promise<void>>()

  private readonly typed: TypedText

  constructor(private delivery?: () => NativeSubmissions['delivery'], drafts: () => NativeDrafts | undefined = () => undefined) {
    this.typed = new TypedText(drafts)
  }

  before(channel: string, args: unknown[]): Promise<void> | undefined {
    const tab = frameTab(channel, args)
    if (typeof tab !== 'string') return
    const wait = this.pending.get(tab)
    if (!wait || !/^(workspace:draft:|workspace:queue-dismiss|submission:)/.test(channel)) return wait
    const delivery = this.delivery?.()
    const route = delivery?.capture(tab)
    return wait.then(() => {
      if (route && !delivery?.current(tab, route)) throw new Error('The chat changed while waiting for the submission')
    })
  }

  send(channel: string, args: unknown[], dispatch: (keys?: ConsoleKeys) => void | Promise<void>): void | Promise<void> {
    const tab = frameTab(channel, args)
    if (typeof tab !== 'string') return dispatch()
    if (channel === 'pty-input' && typeof args[1] === 'string')
      return this.typed.coming(tab, args[1], keys => this.queue(tab, channel, args, () => dispatch(keys)))
    return this.queue(tab, channel, args, dispatch)
  }

  private queue(tab: string, channel: string, args: unknown[], dispatch: () => void | Promise<void>): void | Promise<void> {
    const previous = this.pending.get(tab)
    // Native pages lack the browser outbox. Capture their address before
    // waiting behind another page's send, including for later controls.
    const delivery = this.delivery?.()
    const route = previous && delivery?.capture(tab)
    if (route && channel === 'pty-submit-text' && args[4] === undefined)
      args[4] = { conversationId: route.conversation, engine: route.engine, cwd: route.cwd }
    const result = previous ? previous.then(() => {
      const control = channel === 'session:escape' || channel === 'submission-action' || channel === 'session:interrupt'
      if (!control || !route || delivery?.current(tab, route)) return dispatch()
    }) : dispatch()
    if (!result || (channel !== 'pty-submit-text' && channel !== 'session:escape' && channel !== 'submission-action')) return result
    const release = () => { if (this.pending.get(tab) === barrier) this.pending.delete(tab) }
    const barrier = result.then(release, release)
    this.pending.set(tab, barrier)
    return result
  }
}
