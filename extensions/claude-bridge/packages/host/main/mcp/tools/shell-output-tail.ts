// Text limits and BashOutput cursors count UTF-16 code units. Keep whole
// blocks until a read so a short write never copies the preceding 100 KiB.
export const PREVIEW_LIMIT = 16_384
const BLOCK_SIZE = 4096

/** Track background processes so BashOutput can poll them and KillShell can
 *  terminate them. `stdout`/`stderr` keep the last BG_OUTPUT_CAP characters;
 *  previewing them leaves the model's independent read positions intact. */
export interface BackgroundOutput {
  release?: ReturnType<typeof setTimeout>
  stdout: OutputTail
  stderr: OutputTail
  exitCode: number | null
  exitSignal?: string
  pipesOpen?: boolean
  running: boolean
  command: string
  description?: string
  finishedAt?: number
  stopped?: boolean
  hiddenFromCommands?: boolean
  owner?: string
  tabId?: string | null
  startedAt: number
  tool: string
}

export class OutputTail {
  private blocks: string[] = []
  private retained = 0
  private unread = 0

  constructor(private readonly capacity: number) {}

  push(chunk: string): void {
    if (!chunk) return
    this.unread += chunk.length
    if (chunk.length >= this.capacity) {
      this.blocks = [chunk.slice(-this.capacity)]
      this.retained = this.capacity
      return
    }
    const last = this.blocks.length - 1
    if (last >= 0 && this.blocks[last]!.length + chunk.length <= BLOCK_SIZE) this.blocks[last] += chunk
    else this.blocks.push(chunk)
    this.retained += chunk.length
    while (this.retained - this.blocks[0]!.length >= this.capacity) this.retained -= this.blocks.shift()!.length
  }

  get length(): number {
    return Math.min(this.retained, this.capacity)
  }

  last(limit = this.capacity): string {
    let remaining = Math.min(limit, this.length)
    if (!remaining) return ''
    const end = this.blocks.length - 1
    let first = end
    while (remaining > this.blocks[first]!.length) remaining -= this.blocks[first--]!.length
    const block = this.blocks[first]!
    let start = block.length - remaining
    const unit = block.charCodeAt(start)
    if (unit >= 0xdc00 && unit <= 0xdfff) start++
    const prefix = block.slice(start)
    return first === end ? prefix : prefix + this.blocks.slice(first + 1).join('')
  }

  read(): { fresh: string; lost: number } {
    const fresh = this.last(this.unread)
    const lost = this.unread - fresh.length
    this.unread = 0
    return { fresh, lost }
  }
}

export function shellPreview(stdout: OutputTail, stderr: OutputTail): string {
  if (!stderr.length) return stdout.last(PREVIEW_LIMIT)
  if (stderr.length >= PREVIEW_LIMIT) return stderr.last(PREVIEW_LIMIT)
  const separator = '\n--- stderr ---\n'
  const room = PREVIEW_LIMIT - stderr.length
  return stdout.last(Math.max(0, room - separator.length)) + separator.slice(-room) + stderr.last()
}
