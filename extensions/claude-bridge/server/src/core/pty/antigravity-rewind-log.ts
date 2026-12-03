import fs from 'node:fs'

const UUID = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}'
const created = new RegExp(`Created conversation (${UUID}) \\(backend=`, 'i')
const streaming = new RegExp(`Starting conversation update stream for (${UUID})(?:\\s|$)`, 'i')
const rewinding = new RegExp(`Rewinding conversation (${UUID}) to step (\\d+) \\(conversationOnly=false\\)`, 'i')
const reverted = new RegExp(`Reverted conversation (${UUID}) to step (\\d+), reverted URIs:`, 'i')

/** One CLI process owns this file. A confirmed rewind may replace its root
 * conversation; hooks alone cannot distinguish that root from a child agent.
 * Only the process's stop → new root → created → matching stream proves it.
 * A same-root revert is complete after its matching revert and resumed stream.
 * Selecting literal (current) writes no process acknowledgement; its owned
 * native picker lifecycle is observed by AntigravityRewind instead. */
export class AntigravityRewindLog {
  private offset = 0
  private tail = ''
  private from: string | undefined
  private stopped = false
  private starting = false
  private candidate: string | undefined
  private step: string | undefined
  private reverted = false
  private result: { from: string; to: string } | undefined

  constructor(private readonly file: string) {}

  arm(from: string): void {
    this.cancel()
    this.offset = this.size()
    this.from = from.toLowerCase()
  }

  cancel(): void {
    this.from = undefined
    this.tail = ''
    this.stopped = false
    this.starting = false
    this.candidate = undefined
    this.step = undefined
    this.reverted = false
    this.result = undefined
  }

  private size(): number {
    try {
      return fs.statSync(this.file).size
    } catch {
      return 0
    }
  }

  poll(): { from: string; to: string } | undefined {
    if (!this.from || this.result) return this.result
    const size = this.size()
    // A truncated log cannot prove continuity of this process.
    if (size < this.offset) {
      this.cancel()
      return
    }
    if (size === this.offset) return
    const fd = fs.openSync(this.file, 'r')
    try {
      const buffer = Buffer.alloc(Math.min(size - this.offset, 64 * 1024))
      const count = fs.readSync(fd, buffer, 0, buffer.length, this.offset)
      this.offset += count
      const lines = (this.tail + buffer.toString('utf8', 0, count)).split('\n')
      this.tail = lines.pop()!.slice(-4096)
      for (const line of lines) {
        const rewind = rewinding.exec(line)
        const complete = reverted.exec(line)
        if (rewind) {
          this.step = rewind[1]!.toLowerCase() === this.from ? rewind[2] : undefined
          this.reverted = false
        } else if (complete) {
          this.reverted = complete[1]!.toLowerCase() === this.from && complete[2] === this.step
        } else if (this.reverted && streaming.test(line)) {
          if (streaming.exec(line)![1]!.toLowerCase() === this.from) {
            this.result = { from: this.from, to: this.from }
            return this.result
          }
          this.reverted = false
        } else if (line.includes('Stopping conversation stream')) {
          this.stopped = true
          this.starting = false
          this.candidate = undefined
          this.step = undefined
          this.reverted = false
        } else if (this.stopped && line.includes('Starting new conversation (agent=false)')) {
          this.starting = true
          this.candidate = undefined
        } else if (line.includes('Starting new conversation (agent=true)')) {
          this.starting = false
          this.candidate = undefined
        } else if (this.starting && created.test(line)) {
          this.candidate = created.exec(line)![1]!.toLowerCase()
          this.starting = false
        } else if (this.candidate && streaming.test(line)) {
          const to = streaming.exec(line)![1]!.toLowerCase()
          if (to === this.candidate && to !== this.from) {
            this.result = { from: this.from, to }
            return this.result
          }
          // A different stream does not identify the selected root.
          this.candidate = undefined
        }
      }
    } finally {
      fs.closeSync(fd)
    }
    return this.result
  }
}
