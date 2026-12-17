// Client of `kamin-search` (crates/search): one long-lived process per
// extension host answers the ripgrep command lines of Grep and Glob with what
// ripgrep 15.2.0 would print, so a call does not start `rg.exe` (~25–50 ms on
// Windows). Started on first use; it exits by itself after ten idle minutes
// and when this host's stdin pipe to it closes.
//
// Every failure falls back to ripgrep: no binary, a command it does not
// replicate (`unsupported`), or the process dying under a request. After
// three deaths within a minute it stays off for this host.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { validAnswer, type Answer, type WarmSearchOptions, type WarmSearchResult } from '@kamin/bridge-host/main/mcp/tools/warm-search-protocol'
export type { WarmSearchOptions, WarmSearchResult } from '@kamin/bridge-host/main/mcp/tools/warm-search-protocol'

/** The binary next to the bundled `rg.exe`; Windows only unless configured. */
export function findWarmSearch(env: NodeJS.ProcessEnv = process.env, execPath = process.execPath, platform = process.platform): string | null {
  if (env.KAMIN_SEARCH === '0') return null
  if (env.KAMIN_SEARCH_PATH) return existsSync(env.KAMIN_SEARCH_PATH) ? env.KAMIN_SEARCH_PATH : null
  if (platform !== 'win32') return null
  const hostDir = dirname(execPath)
  for (const candidate of [join(hostDir, '..', 'kamin-search.exe'), join(hostDir, 'kamin-search.exe')]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

const DEATHS_ALLOWED = 3
const DEATH_WINDOW_MS = 60_000

const HEADER_LIMIT = 1_048_576 // 1 MiB
const NEWLINE = 10
const MAX_DELIVERY_MS = 100
const DELIVERY_FRACTION = 0.01

export class WarmSearch {
  private child: ChildProcess | null = null
  private retired = false
  private readonly pending = new Map<number, { settle: (a: Answer | null) => void; progress?: () => void; maxBytes?: number }>()
  private nextId = 1
  private header: Answer | null = null
  private chunks: Buffer[] = []
  /** Bytes consumed in the current header or body, including discarded replies. */
  private buffered = 0
  private deaths: number[] = []

  /** `args`: arguments of the process (tests run a script with node). */
  constructor(
    private readonly binary: string | null,
    private readonly args: string[] = [],
  ) {}

  /** Whether calls can go here at all. */
  get available(): boolean {
    const now = Date.now()
    this.deaths = this.deaths.filter((t) => now - t < DEATH_WINDOW_MS)
    return this.binary !== null && this.deaths.length < DEATHS_ALLOWED
  }

  private assertActive(): void {
    if (this.retired) throw new Error('Search host closed')
  }

  private start(): ChildProcess {
    if (!this.binary) throw new Error('Search worker unavailable')
    // Windows locks the worker's current directory until exit. The search
    // root travels in each request, so the idle worker can live beside Node.
    const windows = process.platform === 'win32'
    const child = spawn(windows ? resolve(this.binary) : this.binary, this.args, {
      cwd: windows ? dirname(process.execPath) : undefined,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })
    child.stdout.on('data', (d: Buffer) => {
      if (this.child === child) this.onData(d)
    })
    child.stdin.on('error', () => {
      /* the process ended; 'close' settles the requests */
    })
    const ended = (): void => {
      if (this.child === child) this.reset(true)
    }
    child.on('close', ended)
    child.on('error', ended)
    // The host's lifetime must not depend on this helper.
    child.unref()
    ;(child.stdout as unknown as { unref?: () => void }).unref?.()
    ;(child.stdin as unknown as { unref?: () => void }).unref?.()
    return child
  }

  private reset(unexpected: boolean): void {
    this.child = null
    this.header = null
    this.chunks = []
    this.buffered = 0
    if (unexpected && this.pending.size) this.deaths.push(Date.now())
    for (const { settle } of this.pending.values()) settle(null)
    this.pending.clear()
  }

  private invalidFrame(): void {
    this.child?.kill()
    this.reset(true)
  }

  private onData(chunk: Buffer): void {
    let offset = 0
    while (offset < chunk.length) {
      if (!this.header) {
        const end = chunk.indexOf(NEWLINE, offset)
        const part = chunk.subarray(offset, end < 0 ? chunk.length : end)
        this.buffered += part.length
        // stderr is capped at 64 KiB before JSON escaping in kamin-search.
        if (this.buffered > HEADER_LIMIT) {
          this.invalidFrame()
          return
        }
        if (end < 0) {
          this.chunks.push(part)
          return
        }
        const line = this.chunks.length ? Buffer.concat([...this.chunks, part], this.buffered) : part
        this.chunks = []
        this.buffered = 0
        offset = end + 1
        try {
          const h = JSON.parse(line.toString('utf8')) as Answer | null
          if (!h || !Number.isSafeInteger(h.id) || h.id < 1 || h.id >= this.nextId ||
              !validAnswer(h, this.pending.get(h.id)?.maxBytes)) {
            this.invalidFrame()
            return
          }
          this.header = h
        } catch {
          this.invalidFrame()
          return
        }
      }
      const answer = this.header
      const pending = this.pending.get(answer.id)
      const count = Math.min(chunk.length - offset, answer.stdoutLen - this.buffered)
      if (pending && count) this.chunks.push(chunk.subarray(offset, offset + count))
      offset += count
      this.buffered += count
      if (this.buffered < answer.stdoutLen) return

      // Copy only the completed body, once. Cancelled IDs still consume their
      // exact wire length so concurrent replies remain aligned.
      if (pending && answer.stdoutLen) answer.stdout = Buffer.concat(this.chunks, answer.stdoutLen)
      this.chunks = []
      this.buffered = 0
      this.header = null
      if (!pending) continue
      if (answer.progress === true) {
        pending.progress?.()
        continue
      }
      this.pending.delete(answer.id)
      pending.settle(answer)
    }
  }

  /** ripgrep's output for `args`, or null when ripgrep must run. */
  async run(args: string[], o: WarmSearchOptions): Promise<WarmSearchResult | null> {
    this.assertActive()
    if (!this.available || o.signal?.aborted) return null
    this.child ??= this.start()
    const child = this.child
    const id = this.nextId++
    // A blocked filesystem read can prevent the worker from observing cancellation.
    // Settle this ID locally without interrupting other searches sharing the pipe.
    const stop = (timedOut: boolean): void => {
      const pending = this.pending.get(id)
      if (!pending) return
      this.pending.delete(id)
      child.stdin?.write(`${JSON.stringify({ id, cancel: true })}\n`)
      pending.settle({ id, code: timedOut ? 2 : 1, stdoutLen: 0, timedOut })
      if (timedOut && !this.pending.size && this.child === child) this.dispose()
    }
    const onAbort = (): void => { stop(false) }
    const deadline = setTimeout(() => { stop(true) }, o.timeoutMs)
    const answer = await new Promise<Answer | null>((resolve) => {
      this.pending.set(id, { settle: resolve, progress: o.onProgress, maxBytes: o.maxBytes })
      o.signal?.addEventListener('abort', onAbort, { once: true })
      // Leave time for a partial result to cross the pipe before the host deadline.
      const timeoutMs = Math.max(1, o.timeoutMs - Math.min(MAX_DELIVERY_MS, Math.floor(o.timeoutMs * DELIVERY_FRACTION)))
      const request = { id, args, cwd: o.cwd, timeoutMs, maxBytes: o.maxBytes, maxRecords: o.maxRecords, newest: o.newest, progress: o.onProgress ? true : undefined }
      ;(child as unknown as { ref?: () => void }).ref?.()
      ;(child.stdout as unknown as { ref?: () => void }).ref?.()
      if (!child.stdin?.write(`${JSON.stringify(request)}\n`)) {
        /* backpressure only delays the request */
      }
    }).finally(() => {
      clearTimeout(deadline)
      // A long-lived signal (the session's) must not collect a listener per call.
      o.signal?.removeEventListener('abort', onAbort)
      if (!this.pending.size && this.child === child) {
        ;(child as unknown as { unref?: () => void }).unref?.()
        ;(child.stdout as unknown as { unref?: () => void }).unref?.()
      }
    })
    // null normally launches ripgrep. Never start a fallback during teardown.
    this.assertActive()
    if (!answer || answer.unsupported !== undefined || answer.code === undefined) return null
    return {
      ...(o.newest && answer.newest === o.newest ? { newest: o.newest } : {}),
      stdout: answer.stdout ?? Buffer.alloc(0),
      stderr: answer.stderr ?? '',
      code: answer.code,
      truncated: answer.truncated === true,
      timedOut: answer.timedOut === true,
    }
  }

  /** Final host shutdown. A process reset alone permits another search. */
  shutdown(): void {
    this.retired = true
    this.dispose()
  }

  /** Ends the current process, allowing reuse after a timeout. */
  dispose(): void {
    this.child?.kill()
    this.reset(false)
  }

  /** Test hook: the running process. */
  get process(): ChildProcess | null {
    return this.child
  }
}

let shared: WarmSearch | undefined

export function disposeWarmSearch(): void {
  shared?.shutdown()
  shared = undefined
}

/** The host's search process client. */
export function warmSearch(): WarmSearch {
  shared ??= new WarmSearch(findWarmSearch())
  return shared
}
