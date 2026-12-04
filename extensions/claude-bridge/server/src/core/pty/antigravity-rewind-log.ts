import fs from 'node:fs'
import { performance } from 'node:perf_hooks'

const UUID = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}'
const created = new RegExp(`Created conversation (${UUID}) \\(backend=`, 'i')
const streaming = new RegExp(`Starting conversation update stream for (${UUID})(?:\\s|$)`, 'i')
const active = new RegExp(`Streaming conversation (${UUID})(?:\\s|$)`, 'i')
const rewinding = new RegExp(`Rewinding conversation (${UUID}) to step (\\d+) \\(conversationOnly=false\\)`, 'i')
const exited = new RegExp(`Stream goroutine exited for (${UUID}), sending completion signal`, 'i')
const reverted = new RegExp(`Reverted conversation (${UUID}) to step (\\d+), reverted URIs:`, 'i')
const sent = new RegExp(`Sending user message to conversation (${UUID}) \\(items=`, 'i')

// glog timestamps are assigned when the CLI emits a record, before its file
// writer can flush it. An offset alone cannot exclude a late flush belonging
// to an earlier request for the very same conversation and target.
function emittedAt(line: string, now: number): number | undefined {
  const match = /^[IWEF](\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{6})\s/.exec(line)
  if (!match) return
  const date = new Date(now)
  date.setMonth(Number(match[1]) - 1, Number(match[2]))
  date.setHours(Number(match[3]), Number(match[4]), Number(match[5]), 0)
  // A request around New Year can still receive a buffered December record.
  if (date.getTime() - now > 183 * 86400_000) date.setFullYear(date.getFullYear() - 1)
  return date.getTime() + Number(match[6]) / 1000
}

/** One CLI process owns this file. A confirmed rewind may replace its root
 * conversation; hooks alone cannot distinguish that root from a child agent.
 * Only the process's stop, new root, created and matching stream prove it.
 * Same-root history changes are confirmed by transcript Reverted steps, not
 * item labels or input. Log checkpoints also bound journal quiescence. */
export class AntigravityRewindLog {
  private offset = 0
  private continuous = true
  private identity?: string
  private boundary: Buffer = Buffer.alloc(0)
  private beginning: Buffer = Buffer.alloc(0)
  private modified = 0
  private tail = ''
  private from: string | undefined
  private owner: string | undefined
  private armedAt = 0
  private stopped = false
  private exited = false
  private streamed = false
  private resumeTarget: string | null | undefined
  private starting = false
  private candidate: string | undefined
  private step: string | undefined
  private reverted = false
  private result: { requestId: string; from: string; to: string } | undefined

  constructor(
    private readonly file: string,
    private readonly now: () => number = () => performance.timeOrigin + performance.now(),
  ) {}

  arm(from: string, owner = from, resumeTarget?: string | null): void {
    this.cancel()
    this.owner = owner
    this.armedAt = this.now()
    const stat = this.stat()
    this.identity = stat && `${stat.dev}:${stat.ino}`
    this.continuous = stat !== undefined
    this.offset = stat?.size ?? 0
    let fd: number | undefined
    try {
      fd = fs.openSync(this.file, 'r')
      this.modified = fs.fstatSync(fd).mtimeMs
      this.beginning = this.sample(fd, 0, Math.min(this.offset, 4096))
      this.boundary = this.readBoundary(fd)
    } catch {
      this.continuous = false
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
    this.from = from.toLowerCase()
    this.resumeTarget = resumeTarget
  }

  cancel(owner?: string): void {
    if (owner !== undefined && owner !== this.owner) return
    this.owner = undefined
    this.from = undefined
    this.tail = ''
    this.boundary = Buffer.alloc(0)
    this.beginning = Buffer.alloc(0)
    this.stopped = false
    this.exited = false
    this.streamed = false
    this.resumeTarget = undefined
    this.starting = false
    this.candidate = undefined
    this.step = undefined
    this.reverted = false
    this.result = undefined
  }

  get rootExited(): boolean {
    return this.stopped && this.exited && this.step === undefined
  }

  private stat(): fs.Stats | undefined {
    try {
      return fs.statSync(this.file)
    } catch {
      return undefined
    }
  }

  get checkpoint(): string {
    try {
      const stat = fs.statSync(this.file)
      return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${this.offset}`
    } catch {
      return 'missing'
    }
  }

  get caughtUp(): boolean {
    if (this.owner === undefined) return true
    let fd: number | undefined
    try {
      fd = fs.openSync(this.file, 'r')
      this.continuous &&= this.readBoundary(fd).equals(this.boundary)
      return this.continuous && this.offset === fs.fstatSync(fd).size && !this.tail
    } catch {
      this.continuous = false
      return false
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  private sample(fd: number, offset: number, length: number): Buffer {
    const buffer = Buffer.alloc(length)
    if (fs.readSync(fd, buffer, 0, length, offset) !== length) throw new Error('CLI journal sample unreadable')
    return buffer
  }

  /** Check both ends of the consumed range; a same-length modification is
   * never an append, even if sampled bytes happen to survive. */
  private readBoundary(fd: number): Buffer {
    const stat = fs.fstatSync(fd)
    if (
      `${stat.dev}:${stat.ino}` !== this.identity ||
      stat.size < this.offset ||
      (stat.size === this.offset && stat.mtimeMs !== this.modified) ||
      !this.sample(fd, 0, this.beginning.length).equals(this.beginning)
    )
      throw new Error('CLI journal continuity lost')
    const length = Math.min(this.offset, 4096)
    return this.sample(fd, this.offset - length, length)
  }

  poll(): { requestId: string; from: string; to: string } | undefined {
    if (this.owner === undefined || this.from === undefined) return
    const stat = this.stat()
    // A truncated log cannot prove continuity of this process.
    if (!this.continuous || !stat || `${stat.dev}:${stat.ino}` !== this.identity || stat.size < this.offset) {
      this.continuous = false
      return
    }
    let fd: number | undefined
    try {
      fd = fs.openSync(this.file, 'r')
      if (!this.readBoundary(fd).equals(this.boundary)) {
        this.continuous = false
        return
      }
      const opened = fs.fstatSync(fd)
      if (`${opened.dev}:${opened.ino}` !== this.identity || opened.size < this.offset) {
        this.continuous = false
        return
      }
      if (opened.size === this.offset) return this.result
      const buffer = Buffer.alloc(Math.min(opened.size - this.offset, 64 * 1024))
      const count = fs.readSync(fd, buffer, 0, buffer.length, this.offset)
      this.offset += count
      this.beginning = this.sample(fd, 0, Math.min(this.offset, 4096))
      this.modified = opened.mtimeMs
      this.boundary = Buffer.concat([this.boundary, buffer.subarray(0, count)]).subarray(-4096)
      const lines = (this.tail + buffer.toString('utf8', 0, count)).split('\n')
      this.tail = lines.pop()!.slice(-4096)
      for (const line of lines) {
        const time = emittedAt(line, this.armedAt)
        if (time === undefined || time < this.armedAt) continue
        const stream = streaming.exec(line)
        if (this.resumeTarget !== undefined) {
          // The conversation manager selects the root. Server update streams
          // also include child agents and cannot identify the selection alone.
          const selected = active.exec(line)?.[1]?.toLowerCase()
          if (selected) this.candidate = selected
          const to = stream?.[1]?.toLowerCase()
          if (to && to === this.candidate && (this.resumeTarget ? to === this.resumeTarget : to !== this.from))
            this.result ??= { requestId: this.owner!, from: this.from, to }
          continue
        }
        const exit = exited.exec(line)
        if (exit?.[1]?.toLowerCase() === this.from) this.exited = true
        const rewind = rewinding.exec(line)
        const complete = reverted.exec(line)
        if (rewind) {
          this.step = rewind[1]!.toLowerCase() === this.from ? rewind[2] : undefined
          this.reverted = false
        } else if (complete) {
          this.reverted = complete[1]!.toLowerCase() === this.from && complete[2] === this.step
        } else if (this.reverted && streaming.test(line)) {
          if (streaming.exec(line)![1]!.toLowerCase() === this.from) {
            this.result = { requestId: this.owner!, from: this.from, to: this.from }
          }
          this.reverted = false
        } else if (line.includes('Stopping conversation stream')) {
          this.stopped = true
          this.starting = false
          this.candidate = undefined
          this.step = undefined
          this.reverted = false
        } else if (this.rootExited && line.includes('Starting new conversation (agent=false)')) {
          this.starting = true
          this.candidate = undefined
          this.streamed = false
        } else if (line.includes('Starting new conversation (agent=true)')) {
          this.starting = false
          this.candidate = undefined
        } else if (this.starting && created.test(line)) {
          this.candidate = created.exec(line)![1]!.toLowerCase()
          this.starting = false
        } else if (this.candidate && streaming.test(line)) {
          const to = streaming.exec(line)![1]!.toLowerCase()
          if (to === this.candidate && to !== this.from) {
            this.streamed = true
          } else {
            // A different stream does not identify the selected root.
            this.candidate = undefined
          }
        } else if (this.streamed && this.candidate && sent.exec(line)?.[1]?.toLowerCase() === this.candidate) {
          this.result = { requestId: this.owner!, from: this.from, to: this.candidate }
        }
      }
    } catch {
      this.continuous = false
      return
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
    return this.result
  }
}
