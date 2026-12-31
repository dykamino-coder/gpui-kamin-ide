// History of a resumed chat before its CLI runs. Opening a chat used to show
// its transcript only after the engine's CLI had started (and, for agy, after
// the token's sync lock and the CLI's first report): an Antigravity chat of 140
// entries opened in about 50 s. The opening now places the session, reads the
// transcript the session's watcher will tail, through the same JsonlWatcher
// and the same frame projection, and sends it at once. The session's own
// watcher continues from where this one ended (`history.continued`), so the
// client gets every record once.
import type WS from 'ws'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { ConversationCostPublisher } from './conversation-cost-publisher'
import { previewAgentsCost } from './agents-cost'
import { JsonlWatcher } from './jsonl-watcher'
import type { TranscriptReader } from './transcript-reader'
import { sendToClient, socketWritable, trySendToClient } from './session-io'
import { transcriptFrames } from './session-jsonl-wiring'
import type { SessionConfig } from '../types/pty'
import type { HistoryEnd } from './transcript-touch'

type History = NonNullable<SessionConfig['history']>

export interface HistoryPreview {
  /** Settles when the history page is out (or there is none); never rejects. */
  done: Promise<void>
  /** Reads further pages of the shown transcript, also after `stop`. */
  reader?: TranscriptReader
  /** The history the session's watcher continues from, once `done`. */
  continuation(): History | undefined
  stop(): void
}

/** Send the paged history of `transcript` to `ws` now. */
export function previewHistory(options: {
  ws: WS
  sessionId: string
  engine: AgentEngineId | undefined
  conversation: boolean
  settingsDir?: string
  transcript: string | null
  history: History | undefined
  /** No session's watcher follows soon: send the segment index too. */
  index?: () => boolean
  stillAsleep?: () => boolean
}): HistoryPreview {
  const { ws, sessionId, transcript } = options
  let settle!: () => void
  const done = new Promise<void>((resolve) => (settle = resolve))
  if (!transcript) {
    settle()
    return { done, continuation: () => undefined, stop: () => {} }
  }
  const frames = transcriptFrames(options.engine, options.conversation, sessionId, options.settingsDir)
  // Спящий чат получает только последнюю страницу. Индекс всё равно проходит
  // весь журнал. Его счётчики дают ту же сумму, что у запущенного чата.
  const cost = new ConversationCostPublisher((totals) => {
    if (options.index?.() && (options.stillAsleep?.() ?? true))
      sendToClient(ws, { type: 'session:cost', sessionId, cost: totals })
  })
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    // Only the first page was the point; the session's watcher tails the file.
    watcher.stop()
    settle()
  }
  const watcher: JsonlWatcher = new JsonlWatcher(
    0,
    (entries, replay) => trySendToClient(ws, frames.entries(entries, replay, watcher.getFilePath())),
    (status) => {
      if (finished) return
      sendToClient(ws, { type: 'jsonl:status', ...status })
      // An empty transcript (no fileHead) has no index to wait for.
      if (status.segmentIndex || (status.replayComplete && !(options.index?.() && status.fileHead))) finish()
      else if (status.replayComplete) settle()
    },
    undefined,
    undefined,
    undefined,
    undefined,
    () => {
      frames.reset()
      if (options.index?.()) cost.reset(transcript)
    },
    (entry, end, file, _start, calls) => {
      if (options.index?.()) cost.accept(entry, end, file, calls)
    },
    () => socketWritable(ws),
    { ...options.history, mode: 'paged' },
  )
  // Индекс сбрасывает счётчики в начале чтения. Долю помощников добавляем
  // после этого сброса и до первой суммы, даже если база ответила раньше.
  const agents =
    options.index?.() && options.stillAsleep
      ? previewAgentsCost(transcript, options.conversation ? options.settingsDir : undefined)
      : undefined
  watcher.onStatsReady = (file) => {
    if (!agents) {
      if (options.index?.()) cost.finishReplay(file)
      return
    }
    void agents.then((parts) => {
      if (!options.index?.() || !options.stillAsleep?.()) return
      cost.setAgents(parts)
      cost.finishReplay(file)
    })
  }
  watcher.start(transcript)
  return {
    done,
    reader: watcher,
    continuation: () => continueFrom(watcher.historyEnd()),
    stop: () => {
      cost.dispose()
      finish()
    },
  }
}

/** The history a later watcher of the same file goes on from: the client shows it up to `end`.
 *  Without an end (no paged page was delivered) the new watcher sends the history as before. */
export function continueFrom(end: HistoryEnd | null | undefined): History | undefined {
  return end ? { mode: 'paged', cursor: end, continued: true } : undefined
}
