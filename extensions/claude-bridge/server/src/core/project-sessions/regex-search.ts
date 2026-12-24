// A caller's regular expression runs on its own thread. V8 backtracks, and an
// ordinary pattern is enough to make that quadratic: `.*error.*timeout` over one
// 200 KB line took 22 s, during which no chat of the server got an answer.
// On a thread it costs the caller alone, and it is stopped at a deadline.

import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import type { Found } from './search-snippets'

/** Time one entry may take. A linear pattern needs milliseconds for the largest. */
const ENTRY_MS = 2000

/** The built server has the thread's file beside it as JavaScript (build.mjs). */
const THREAD = import.meta.url.endsWith('.ts') ? 'regex-worker.ts' : 'regex-worker.mjs'

export class SlowPattern extends Error {}

export class RegexSearch implements AsyncDisposable {
  private thread: Promise<Worker> | undefined

  constructor(
    private readonly pattern: RegExp,
    private readonly context: number,
    private readonly signal?: AbortSignal,
  ) {}

  /** Matches in `text`, one call at a time. Throws SlowPattern past the deadline. */
  async find(text: string): Promise<Found> {
    const worker = await (this.thread ??= this.start())
    const deadline = AbortSignal.timeout(ENTRY_MS)
    const reply = once(worker, 'message', { signal: this.signal ? AbortSignal.any([this.signal, deadline]) : deadline })
    worker.postMessage(text)
    try {
      const [found] = (await reply) as [Found]
      return found
    } catch (error) {
      this.signal?.throwIfAborted()
      throw deadline.aborted ? new SlowPattern() : error
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await (await this.thread)?.terminate()
  }

  private async start(): Promise<Worker> {
    // In a checkout the file is plain TypeScript that Node runs itself: without the
    // server's own loader flags it starts several times faster.
    const worker = new Worker(new URL(THREAD, import.meta.url), {
      workerData: { pattern: this.pattern, context: this.context },
      execArgv: [],
    })
    await once(worker, 'online')
    return worker
  }
}
