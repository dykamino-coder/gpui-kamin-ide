// The chat's live view of one streamed answer: observes the bytes on their way
// to the CLI and builds the entry the chat shows until the transcript has it.
import type { Buffer } from 'node:buffer'
import type * as http from 'node:http'
import { PassThrough } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { warnLog } from '../logging'
import { compactionMarker } from './compaction-request'
import { EntrySynthesizer, type SynthAssistantEntry } from './entry-synthesizer'
import type { NativeMitmOptions } from './mitm-options'
import { MAX_SSE_EVENT_LENGTH, SseStreamParser } from './sse-parser'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Between two counts of a summary that is being written. */
const COMPACTION_COUNT_MS = 1000

type Callbacks = ConstructorParameters<typeof EntrySynthesizer>[0]['callbacks']

/** The agent that asked. The CLI stamps `x-claude-code-agent-id`
 *  (`<name>-<n>@<team>`, or the id of the agent) on every teammate/subagent request and NOTHING on the
 *  main agent's. A teammate runs on a non-Haiku model, so the response-side
 *  side-quest heuristics can't tell its stream from a main turn: marking its
 *  entry sidechain from the first byte keeps it out of the main chat. */
export function requestingAgent(req: http.IncomingMessage): string | undefined {
  const header = req.headers['x-claude-code-agent-id']
  return (Array.isArray(header) ? header[0] : header) || undefined
}

/** Whether the CLI asks for itself: a title, the recap of a chat left alone, a
 *  `/btw`. The CLI names the class of each request, and only the `main` one is
 *  an answer of the chat; the summary of a compaction has its own marker. No row
 *  is stored under the id of any other answer, so nothing would ever take its
 *  live copy off the chat. Undefined: a CLI that does not name it. */
export function isSideRequest(req: http.IncomingMessage): boolean | undefined {
  const kind = requestClass(req)
  return kind === undefined ? undefined : kind !== 'main' && kind !== 'compaction'
}

export function requestClass(req: http.IncomingMessage): string | undefined {
  const header = req.headers['x-claude-code-request-class']
  return (Array.isArray(header) ? header[0] : header) || undefined
}

export class LiveView {
  private readonly synth: EntrySynthesizer
  private readonly parser = new SseStreamParser()
  private readonly decoder = new StringDecoder('utf8')
  private readonly tee = new PassThrough()
  // Accounting (#73): a completed answer with 0 events fed is the parser's
  // fault; with events and an empty chat the break is downstream.
  bytes = 0
  events = 0

  constructor(
    private readonly opts: NativeMitmOptions,
    private readonly subagentId: string | undefined,
    compacting: boolean,
    private readonly rules = new Set<string>(),
    side?: boolean,
  ) {
    this.synth = new EntrySynthesizer({
      ptySessionId: opts.ptySessionId,
      cliConversationId: opts.cliConversationId,
      mainModel: opts.mainModel,
      ...(subagentId ? { markSidechain: true, subagentId } : { markSidechain: side }),
      callbacks: compacting ? compactionCallbacks(opts, subagentId) : answerCallbacks(opts),
    })
    this.tee.on('data', (chunk: Buffer) => this.observe(chunk))
    this.tee.on('end', () => this.finish())
    // CRITICAL: without this listener, destroy(err) on a mid-stream upstream
    // abort emits an unhandled 'error' → uncaughtException, and the global
    // handler may shut down EVERY session on the server. The entry is finalized
    // through abort() on the upstream-error / res-close paths.
    this.tee.on('error', () => {
      /* consumed */
    })
  }

  write(chunk: Buffer): void {
    try {
      this.tee.write(chunk)
    } catch {
      /* already destroyed */
    }
  }

  end(): void {
    this.tee.end()
  }

  /** The answer ends early; `hard`: nothing after this may show. */
  abort(reason: string, hard: boolean): void {
    try {
      this.synth.abort(reason, hard)
    } catch {
      /* ignore */
    }
  }

  destroy(err: Error): void {
    this.tee.destroy(err)
  }

  private observe(chunk: Buffer): void {
    this.bytes += chunk.length
    try {
      if (this.parser.overflowed) return
      const events = this.parser.push(this.decoder.write(chunk))
      if (events.length > 0) {
        this.events += events.length
        for (const event of events)
          if (event.type === 'content_block_start' && event.content_block.type === 'tool_use')
            this.opts.onToolUse?.(event.content_block.id, this.rules, this.subagentId)
        this.synth.feed(events)
      }
      if (this.parser.overflowed) {
        // The CLI still receives every byte; only the live view of this
        // response ends here, and its transcript entry replaces it.
        warnLog('[mitm] sse event exceeds the projection limit', { limit: MAX_SSE_EVENT_LENGTH, bytes: this.bytes })
        this.synth.abort('sse-event-too-large', true)
      }
    } catch (e) {
      warnLog('[mitm] sse feed error', { error: errorText(e) })
    }
  }

  private finish(): void {
    try {
      const tail = [...this.parser.push(this.decoder.end()), ...this.parser.end()]
      if (tail.length > 0) this.synth.feed(tail)
    } catch (error) {
      warnLog('[mitm] sse final feed error', { error: String(error) })
    }
  }
}

function answerCallbacks(opts: NativeMitmOptions): Callbacks {
  return {
    onUpdate: (entry) => {
      if (!entry.__streaming) opts.onUsage?.(entry)
      opts.onEntryUpdate(entry, !!entry.isSidechain)
    },
    ...(opts.onSnapshot ? { onSnapshot: opts.onSnapshot } : {}),
    ...(opts.onDelta ? { onDelta: opts.onDelta } : {}),
  }
}

/** The summary text is not a chat answer. Clients get only a contentless
 *  marker that opens and closes the "Compacting" state and counts in between. */
function compactionCallbacks(opts: NativeMitmOptions, subagentId: string | undefined): Callbacks {
  let told = 0
  const tell = (entry: SynthAssistantEntry) => {
    told = Date.now()
    opts.onSnapshot?.(compactionMarker(entry))
  }
  return {
    onUpdate: (entry: SynthAssistantEntry) => {
      if (!entry.__streaming) opts.onUsage?.(entry)
      // A side quest of the CLI meanwhile is no answer to the compaction.
      if (!entry.__streaming && entry.message.stop_reason && !!entry.isSidechain === !!subagentId)
        opts.compaction?.()?.answered(subagentId)
      opts.onEntryUpdate(compactionMarker(entry), !!entry.isSidechain)
      if (entry.__streaming && told && Date.now() - told >= COMPACTION_COUNT_MS) tell(entry)
    },
    onSnapshot: tell,
  }
}
