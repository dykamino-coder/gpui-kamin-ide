// ============================================================================
// An ACP session's segment transcript, written as it streams:
// AcpEvent → AcpEventNormalizer (the only ACP-aware step) → AgentEvent →
// the transcript projector codex already uses (same JsonlEntry shape, engine
// id on every line) → TranscriptAppender. The segment pump copies the file
// into the conversation's unified log as it does for codex; neither that log
// nor conversation.json changes.
//
// Fast by construction: entries are serialized once and appended through one
// open descriptor in batches — everything one burst of agent output produced
// goes out in a single write on the next turn of the event loop, or earlier
// when the batch passes its size cap. The file is never read back, except its
// tail once at open to continue the parent chain.
// ============================================================================

import fs from 'node:fs'
import path from 'node:path'
import type { AgentEvent } from '../../shared/agent-events'
import type { JsonlEntry } from '../../shared/jsonl-types'
import { CodexTranscriptProjector } from '../codex/transcript'
import { lastUuidIn } from '../conversation/unified-log'
import { noteAppended } from '../engine/transcript-digest'
import type { AcpEvent } from './events'
import { AcpEventNormalizer } from './normalize'
import type { ContentBlock } from './protocol'

/** Batched append-only writer of one transcript file. */
export class TranscriptAppender {
  private fd: number | undefined
  private lines: string[] = []
  private chars = 0
  private scheduled = false
  private readonly maxBatchChars: number
  /** Writes made, for tests and the batching measurement. */
  writes = 0

  constructor(
    readonly file: string,
    private readonly options: { maxBatchChars?: number; onError?: (error: Error) => void } = {},
  ) {
    this.maxBatchChars = options.maxBatchChars ?? 256 * 1024
  }

  append(entry: JsonlEntry): void {
    const line = JSON.stringify(entry)
    this.lines.push(line)
    this.chars += line.length + 1
    if (this.chars >= this.maxBatchChars) this.flush()
    else if (!this.scheduled) {
      this.scheduled = true
      setImmediate(() => {
        this.scheduled = false
        this.flush()
      })
    }
  }

  flush(): void {
    if (this.lines.length === 0) return
    const data = Buffer.from(this.lines.join('\n') + '\n')
    this.lines = []
    this.chars = 0
    try {
      if (this.fd === undefined) {
        fs.mkdirSync(path.dirname(this.file), { recursive: true })
        this.fd = fs.openSync(this.file, 'a', 0o600)
      }
      for (let at = 0; at < data.length;) at += fs.writeSync(this.fd, data, at)
      this.writes++
      noteAppended(this.file)
    } catch (error) {
      this.options.onError?.(error as Error)
    }
  }

  close(): void {
    this.flush()
    if (this.fd !== undefined) fs.closeSync(this.fd)
    this.fd = undefined
  }
}

export interface AcpTranscriptOptions {
  file: string
  /** The engine's registry id, written on every line. */
  engine: string
  cwd?: string
  /** Map history the agent replays on session/load. Default: only when the
   *  file holds no conversation yet (otherwise it is already written). */
  mapReplay?: boolean
  /** Sees every normalized event (live deltas for the client). */
  onAgentEvent?: (event: AgentEvent) => void
  onError?: (error: Error) => void
  now?: () => number
}

export class AcpTranscriptRecorder {
  private readonly normalizer: AcpEventNormalizer
  private readonly projector: CodexTranscriptProjector
  private readonly appender: TranscriptAppender
  private readonly sink: (event: AgentEvent) => void

  constructor(options: AcpTranscriptOptions) {
    const parent = lastUuidIn(options.file)
    this.normalizer = new AcpEventNormalizer({ mapReplay: options.mapReplay ?? parent === null, now: options.now })
    this.projector = new CodexTranscriptProjector(options.cwd, parent, options.engine)
    this.appender = new TranscriptAppender(options.file, { onError: options.onError })
    const onAgentEvent = options.onAgentEvent
    this.sink = (event) => {
      onAgentEvent?.(event)
      for (const entry of this.projector.project(event)) this.appender.append(entry)
    }
  }

  setModel(model: string | null): void {
    this.projector.setModel(model)
  }

  /** The prompt the client sent to the agent. */
  prompt(sessionId: string, prompt: readonly ContentBlock[]): void {
    this.normalizer.prompt(sessionId, prompt, this.sink)
  }

  /** Pass as `agent.onEvent(recorder.onEvent)`. */
  readonly onEvent = (event: AcpEvent): void => {
    this.normalizer.normalize(event, this.sink)
  }

  get writes(): number {
    return this.appender.writes
  }

  flush(): void {
    this.appender.flush()
  }

  close(): void {
    this.appender.close()
  }
}
