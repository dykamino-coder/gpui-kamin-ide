// The `configPending` resume (types/ws.ts WsMsgSessionResume): the client asks
// for its chat before its hook upload finished. The chat is shown at once —
// `session:created` with `cliPending`, then its history — and the engine starts
// once the upload result came (`session:config-ready`): a Codex/Antigravity
// CLI reads its hooks at start. Messages sent meanwhile wait in session-ws as
// they do during a wake, as Queued, and go to the CLI once it takes input.
import { sendFrameNow } from './session-wire'
import { randomUUID } from 'node:crypto'
import type WS from 'ws'
import { sendToClient } from './session-io'
import { SESSION_PROTOCOLS } from './client-elicitation'
import { INPUT_BUDGET } from './session-input-budget'
import { previewHistory, type HistoryPreview } from './session-history-preview'
import type { SessionOpening, SessionPlacement } from './session-core'
import type { SessionConfig } from '../types/pty'
import type { ResumeSettings } from './engine-driver'
import { registeredTimers } from '../utils/registered-timers'
import { publishOpeningWindow } from './sleep-window'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-ws-opening')

// Bound both paths below the client's 25 s establishment timeout.
const CONFIG_WAIT_MS = 15_000

export interface ConfigResult {
  hookSyncFailed: boolean
  codexHookProtocol?: 1
}

/** A socket's `session:config-ready`: it may come before the resume handler
 *  asks for it (the handler awaits the token first). */
export class ConfigMailbox {
  private attach?: { id: string; finish: (result?: ConfigResult) => void }
  private result: ConfigResult | null = null
  private waiter: ((result?: ConfigResult) => void) | null = null

  /** A new `configPending` resume: an answer meant for an earlier one is void. */
  reset(): void {
    this.attach?.finish()
    // Wake the opening too: leaving ready() unresolved holds the conversation
    // lock and the session admission slot after the socket has gone.
    this.waiter?.()
    this.result = null
    this.waiter = null
  }

  /** Request configuration independently of admission to a live stream.
   * The background synchronizer retries failures before allowing new turns. */
  async forAttach(
    ws: WS,
    msg: Partial<ConfigResult> & { configPending?: true; configOnAttach?: true },
  ): Promise<ConfigResult> {
    if (msg.configPending !== true || msg.configOnAttach !== true)
      return {
        hookSyncFailed: msg.hookSyncFailed === true,
        codexHookProtocol: msg.codexHookProtocol === 1 ? 1 : undefined,
      }
    const id = randomUUID()
    const result = await new Promise<ConfigResult | undefined>((resolve) => {
      const timer = setTimeout(() => finish(), CONFIG_WAIT_MS)
      const finish = (value?: ConfigResult) => {
        clearTimeout(timer)
        this.attach = undefined
        resolve(value)
      }
      this.attach = { id, finish }
      try {
        // A closed socket cannot answer: release the opening at once.
        if (!sendFrameNow(ws, { type: 'session:config-request', attachId: id })) finish()
      } catch {
        finish()
      }
    })
    if (result?.codexHookProtocol !== 1 || result.hookSyncFailed)
      throw new Error('Workspace hooks could not be synchronized. Reconnect this chat after workspace sync succeeds.')
    return result
  }

  deliver(result: ConfigResult, attachId?: string): void {
    if (attachId !== undefined) {
      if (this.attach?.id === attachId) this.attach.finish(result)
      return
    }
    const waiter = this.waiter
    this.waiter = null
    if (waiter) waiter(result)
    else this.result = result
  }

  next(): Promise<ConfigResult | undefined> {
    const result = this.result
    this.result = null
    if (result) return Promise.resolve(result)
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(), CONFIG_WAIT_MS)
      timer.unref()
      const finish = (value?: ConfigResult) => {
        clearTimeout(timer)
        if (this.waiter === finish) this.waiter = null
        resolve(value)
      }
      this.waiter = finish
    })
  }
}

/** How long the engine start waits for the history page to go out. A client
 *  that does not read keeps its preview; the session's watcher sends it again. */
const PREVIEW_WAIT_MS = 5_000

export function configPendingOpening(options: {
  ws: WS
  tokenId: string
  /** The config createSession gets; the upload result and the history the
   *  session's watcher continues from are written into it before the start. */
  config: SessionConfig
  requestedId: string
  /** The chat stays asleep after this: its settings and its segment index are sent here, not by a session. */
  asleep?: ResumeSettings
  stillAsleep?: () => boolean
  /** Asked at the start; absent: the config already has the upload's result. */
  configReady?: () => Promise<ConfigResult | undefined>
  onPlaced?(placement: SessionPlacement): void
}): SessionOpening & {
  stop(): void
  reader(): HistoryPreview['reader']
  /** The history page is out, or its client does not read. */
  shown(): Promise<void>
  /** No start follows: the chat rests as it is shown. */
  rest(): void
} {
  const { ws, config } = options
  const clientHistory = config.history
  let preview: HistoryPreview | undefined
  let resting = !!options.asleep
  const shown = async () => {
    if (!preview) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([preview.done, new Promise<void>((resolve) => (timer = setTimeout(resolve, PREVIEW_WAIT_MS)))])
    clearTimeout(timer)
  }
  return {
    placed(placement) {
      options.onPlaced?.(placement)
      sendToClient(ws, {
        type: 'session:created',
        ...SESSION_PROTOCOLS,
        inputBytes: INPUT_BUDGET.bytes,
        sessionId: placement.sessionId,
        engine: placement.engine,
        cliPending: true,
        ...options.asleep,
        resumeNotFound: placement.resumeNotFound || undefined,
      })
      publishOpeningWindow(ws, {
        tokenId: options.tokenId,
        sessionId: placement.sessionId,
        names: [placement.conversationId, config.resumeConversationId, options.requestedId],
        asleep: !!options.asleep,
      })
      if (!placement.transcript) {
        // Nothing to show: say so now, as a fresh session's watcher does.
        sendToClient(ws, { type: 'jsonl:status', status: 'searching', replayComplete: true })
        return
      }
      // The client clears its old cache on identity change. Bind the alias
      // before preview rows arrive, since the live watcher skips those rows.
      // The driver still issues the authoritative versioned announcement.
      const { conversationId, sessionId } = placement
      if (!placement.resumeNotFound && conversationId && conversationId !== options.requestedId) {
        sendToClient(ws, { type: 'session:conversation-id', sessionId, conversationId })
      }
      preview = previewHistory({
        ws,
        sessionId: placement.sessionId,
        engine: placement.engine,
        conversation: placement.conversation,
        transcript: placement.transcript,
        settingsDir: placement.settingsDir,
        history: clientHistory,
        index: () => resting,
        stillAsleep: options.stillAsleep,
      })
    },
    async ready() {
      if (options.configReady) {
        const result = await options.configReady()
        if (!result) throw new Error('Workspace configuration did not arrive before startup ended')
        config.hookSyncFailed = result.hookSyncFailed
        config.codexHookProtocol = result.codexHookProtocol
      }
      if (!preview) return
      await shown()
      preview.stop()
      const continued = preview.continuation()
      // Without an end the session's watcher sends the history again from the
      // client's own cursor; the client drops what it already has.
      if (continued) config.history = continued
    },
    stop() {
      preview?.stop()
    },
    reader: () => preview?.reader,
    shown,
    rest: () => void (resting = true),
  }
}
