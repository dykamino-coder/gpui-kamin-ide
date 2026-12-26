// Tells the CLI's conversation-compaction request (manual /compact and
// auto-compact alike) from a normal turn, at the request body. The CLI's module
// says it by event (compaction-window.ts); this also serves a CLI without the
// module.
//
// The CLI asks for the summary in one of two ways (both in the 2.1.354 bundle):
//   - the chat's own request with one more user message at the end, so that the
//     prompt cache still applies. This is the usual one (captured from the CLI);
//   - a separate request with a system prompt of its own.
// The streamed answer is the `<analysis>…<summary>` text that the TUI never
// shows: the TUI shows "Compacting conversation…" and then the compact boundary
// plus the summary row. Streaming it into the chat as an assistant answer leaves
// a ghost stub too, because no canonical assistant row with that message id is
// ever written.
//
// We match raw JSON: a structural key and the start of its text. Inside a
// message the same prose is a JSON string, so the quotes around it are escaped
// (`\"`) and the raw bytes differ: quoting the prompt in a chat cannot trigger
// the match. A prompt that starts an earlier message is history: any assistant
// message after it takes the match back.
// The scan streams over the request body: no buffering, only a tail shorter than
// the longest pattern is carried between chunks.

import { Buffer } from 'node:buffer'
import { Transform, type TransformCallback } from 'node:stream'
import type { SynthAssistantEntry } from './entry-synthesizer'

export const COMPACTION_SYSTEM_PROMPT = 'You are a helpful AI assistant tasked with summarizing conversations.'
export const COMPACTION_MESSAGE_START = 'CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.'
/** Other tool-free requests may open the same way; only this one asks for the summary. */
export const COMPACTION_MESSAGE_TASK = 'Your task is to create a detailed summary of th'

type Step = 'system' | 'start' | 'task' | 'answer'
// No closing quote: a CLI that appends to the same block still matches.
const opens = (key: string, prompt: string): Buffer => Buffer.from(`"${key}":${JSON.stringify(prompt).slice(0, -1)}`)
const PATTERNS: ReadonlyArray<readonly [Step, Buffer]> = [
  ['system', opens('text', COMPACTION_SYSTEM_PROMPT)],
  ['start', opens('content', COMPACTION_MESSAGE_START)],
  ['start', opens('text', COMPACTION_MESSAGE_START)],
  ['task', Buffer.from(COMPACTION_MESSAGE_TASK)],
  ['answer', Buffer.from('"role":"assistant"')],
]
const KEEP = Math.max(...PATTERNS.map(([, pattern]) => pattern.length)) - 1

class CompactionScan {
  private system = false
  private message: 'no' | 'started' | 'yes' = 'no'
  private tail: Buffer = Buffer.alloc(0)

  get matched(): boolean {
    return this.system || this.message === 'yes'
  }

  push(chunk: Buffer): void {
    if (this.system) return
    const window = this.tail.length ? Buffer.concat([this.tail, chunk]) : chunk
    const found: Array<{ at: number; step: Step }> = []
    for (const [step, pattern] of PATTERNS)
      for (let at = window.indexOf(pattern); at >= 0; at = window.indexOf(pattern, at + 1))
        // A match that ends inside the tail was counted with the previous chunk.
        if (at + pattern.length > this.tail.length) found.push({ at, step })
    for (const { step } of found.sort((a, b) => a.at - b.at)) {
      if (step === 'system') this.system = true
      else if (step === 'start') this.message = 'started'
      else if (step === 'answer') this.message = 'no'
      else if (this.message === 'started') this.message = 'yes'
    }
    this.tail = Buffer.from(window.subarray(Math.max(0, window.length - KEEP)))
  }
}

/** Whole-body check (buffered diagnostic path, tests). */
export function isCompactionRequestBody(body: Buffer | string): boolean {
  const scan = new CompactionScan()
  scan.push(typeof body === 'string' ? Buffer.from(body, 'utf8') : body)
  return scan.matched
}

/** Pass-through that records whether the body asked for a compaction. `also` reads the same bytes. */
export class CompactionRequestScanner extends Transform {
  private readonly scan = new CompactionScan()

  constructor(private readonly also?: (chunk: Buffer) => void) {
    super()
  }

  get matched(): boolean {
    return this.scan.matched
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    this.scan.push(chunk)
    this.also?.(chunk)
    done(null, chunk)
  }
}
/** A token is about four characters, the CLI's own estimate for text it is still receiving. */
const CHARACTERS_PER_TOKEN = 4

function tokensWritten({ content }: SynthAssistantEntry['message']): number {
  let characters = 0
  for (const block of content)
    characters += block.type === 'text' ? block.text.length : block.type === 'thinking' ? block.thinking.length : 0
  return Math.round(characters / CHARACTERS_PER_TOKEN)
}

/** What a client sees of a compaction stream: same message id and lifecycle
 *  (`__streaming` until the final snapshot), how much is written, no content. */
export function compactionMarker(entry: SynthAssistantEntry): SynthAssistantEntry {
  return {
    ...entry,
    message: { ...entry.message, content: [] },
    __streamingActiveBlock: undefined,
    __compaction: true,
    __compactionTokens: tokensWritten(entry.message),
  }
}
