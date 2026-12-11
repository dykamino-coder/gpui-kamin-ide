// The `configPending` resume (types/ws.ts WsMsgSessionResume): the client asks
// for its chat before its hook upload finished. The chat is shown at once —
// `session:created` with `cliPending`, then its history — and the engine starts
// once the upload result came (`session:config-ready`): a Codex/Antigravity
// CLI reads its hooks at start. Messages sent meanwhile wait in session-ws as
// they do during a wake, as Queued, and go to the CLI once it takes input.
import type WS from 'ws'
import { sendToClient } from './session-io'
import { INPUT_BUDGET } from './session-input-budget'
import { previewHistory, type HistoryPreview } from './session-history-preview'
import type { SessionOpening, SessionPlacement } from './session-core'
import type { SessionConfig } from '../types/pty'

export interface ConfigResult {
  hookSyncFailed: boolean
  codexHookProtocol?: 1
}

/** A socket's `session:config-ready`: it may come before the resume handler
 *  asks for it (the handler awaits the token first). */
export class ConfigMailbox {
  private result: ConfigResult | null = null
  private waiter: ((result: ConfigResult) => void) | null = null

  /** A new `configPending` resume: an answer meant for an earlier one is void. */
  reset(): void {
    this.result = null
    this.waiter = null
  }

  deliver(result: ConfigResult): void {
    const waiter = this.waiter
    this.waiter = null
    if (waiter) waiter(result)
    else this.result = result
  }

  next(): Promise<ConfigResult> {
    const result = this.result
    this.result = null
    if (result) return Promise.resolve(result)
    return new Promise((resolve) => (this.waiter = resolve))
  }
}

/** How long the engine start waits for the history page to go out. A client
 *  that does not read keeps its preview; the session's watcher sends it again. */
const PREVIEW_WAIT_MS = 5_000

export function configPendingOpening(options: {
  ws: WS
  /** The config createSession gets; the upload result and the history the
   *  session's watcher continues from are written into it before the start. */
  config: SessionConfig
  configReady: Promise<ConfigResult>
  onPlaced(placement: SessionPlacement): void
}): SessionOpening & { stop(): void } {
  const { ws, config } = options
  const clientHistory = config.history
  let preview: HistoryPreview | undefined
  return {
    placed(placement) {
      options.onPlaced(placement)
      sendToClient(ws, {
        type: 'session:created',
        sessionEndProtocol: 1,
        inputBytes: INPUT_BUDGET.bytes,
        sessionId: placement.sessionId,
        engine: placement.engine,
        cliPending: true,
        resumeNotFound: placement.resumeNotFound || undefined,
      })
      if (!placement.transcript) {
        // Nothing to show: say so now, as a fresh session's watcher does.
        sendToClient(ws, { type: 'jsonl:status', status: 'searching', replayComplete: true })
        return
      }
      preview = previewHistory({
        ws,
        sessionId: placement.sessionId,
        engine: placement.engine,
        conversation: placement.conversation,
        transcript: placement.transcript,
        history: clientHistory,
      })
    },
    async ready() {
      const result = await options.configReady
      config.hookSyncFailed = result.hookSyncFailed
      config.codexHookProtocol = result.codexHookProtocol
      if (!preview) return
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([preview.done, new Promise<void>((resolve) => (timer = setTimeout(resolve, PREVIEW_WAIT_MS)))])
      clearTimeout(timer)
      preview.stop()
      const continued = preview.continuation()
      // Without an end the session's watcher sends the history again from the
      // client's own cursor; the client drops what it already has.
      if (continued) config.history = continued
    },
    stop() {
      preview?.stop()
    },
  }
}
