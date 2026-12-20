import headless from '@xterm/headless'
import serialization from '@xterm/addon-serialize'
import { TerminalColors } from '@kamin/bridge-contracts/terminal-colors'

const { Terminal } = headless
const { SerializeAddon } = serialization
export const SCROLLBACK = 5000
const MAX_BATCH = 64 * 1024
interface Batch { data: string[]; bytes: number; committed(data: string): void }
const MAX_PENDING = 2 * 1024 * 1024
const MAX_SNAPSHOT = 8 * 1024 * 1024

interface Snapshot { readonly screen: string; readonly truncated: boolean }

/** At most one bounded serialization per workspace, even with 32 active shells. */
export class TerminalSnapshotCache {
  private entry?: { owner: TerminalScreen; value: Snapshot; expiry: NodeJS.Timeout }

  get(owner: TerminalScreen): Snapshot | undefined {
    return this.entry?.owner === owner ? this.entry.value : undefined
  }

  store(owner: TerminalScreen, value: Snapshot): Snapshot {
    if (this.entry) clearTimeout(this.entry.expiry)
    const expiry = setTimeout(() => { this.entry = undefined }, 2000).unref()
    this.entry = { owner, value: Object.freeze(value), expiry }
    return value
  }

  invalidate(owner: TerminalScreen): void {
    if (this.entry?.owner !== owner) return
    clearTimeout(this.entry.expiry)
    this.entry = undefined
  }
}

// One UTF-16 code unit takes between one and six bytes in a JSON string.
// Only ambiguous sizes need an exact measurement, bounded to one chunk.
export function exceedsSnapshotBudget(screen: string): boolean {
  let remaining = MAX_SNAPSHOT - 2
  if (screen.length * 6 <= remaining) return false
  for (let start = 0; start < screen.length;) {
    if (screen.length - start > remaining) return true
    let end = Math.min(start + MAX_BATCH, screen.length)
    const last = screen.charCodeAt(end - 1)
    if (end < screen.length && last >= 0xd800 && last <= 0xdbff) end--
    remaining -= Buffer.byteLength(JSON.stringify(screen.slice(start, end))) - 2
    start = end
  }
  return remaining < 0
}

// Each populated single-width cell contributes at least one byte. A change
// between two adjacent foreground colors also needs at least ESC [ 0 m
// (nine JSON bytes). Only skip a serialization when that lower bound alone
// exceeds the limit. Sparse output can always fall back to the exact check.
function initialScrollback(terminal: InstanceType<typeof Terminal>): number {
  const buffer = terminal.buffer.normal
  if (buffer.length * terminal.cols * 10 <= MAX_SNAPSHOT) return SCROLLBACK
  const cell = buffer.getNullCell()
  let minimum = 0
  let lines = SCROLLBACK
  for (let row = buffer.length - 1; row >= 0; row--) {
    const line = buffer.getLine(row)
    if (!line) continue
    let last = -1
    for (let col = 0; col < terminal.cols; col++) {
      if (!line.getCell(col, cell) || cell.getWidth() !== 1 || !cell.getCode()) {
        last = -1
        continue
      }
      const color = cell.getFgColor()
      minimum += last >= 0 && color !== last ? 10 : 1
      last = color
    }
    if (minimum > MAX_SNAPSHOT) {
      const covered = buffer.length - row - terminal.rows
      while (lines && lines >= covered) lines = Math.floor(lines / 2)
      break
    }
    if (minimum + row * terminal.cols * 10 <= MAX_SNAPSHOT) break
    // Do not scan a large plain buffer just to discover it may fit. A poor
    // sample only sends us back to the exact serializer, never drops rows.
    if (buffer.length - row === 32 && minimum * buffer.length <= 32 * MAX_SNAPSHOT) break
  }
  return lines
}

/** Ordered parser + snapshots; never retain an unbounded raw output log. */
export class TerminalScreen {
  private readonly terminal: InstanceType<typeof Terminal>
  private readonly serializer = new SerializeAddon()
  private readonly colors = new TerminalColors()
  private queue = Promise.resolve()
  private batch?: Batch
  private pending = 0
  private closed = false
  private overflowed = false

  constructor(cols: number, rows: number, private overflow: () => void, respond: (data: string) => void = () => {},
    private readonly cache = new TerminalSnapshotCache()) {
    this.terminal = new Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true,
      // Character geometry belongs to the host even when no browser exists.
      windowOptions: { getWinSizeChars: true } })
    this.terminal.loadAddon(this.serializer)
    this.terminal.onData(respond)
    this.colors.attach(this.terminal.parser, respond)
  }

  write(data: string, committed: Batch['committed']): void {
    if (this.closed || this.overflowed) return
    const bytes = Buffer.byteLength(data)
    if (this.pending + bytes > MAX_PENDING) {
      this.overflowed = true
      this.overflow()
      return
    }
    if (!bytes) return
    this.pending += bytes
    // xterm schedules an asynchronous parse per write. Batch only output
    // queued behind the same operation and delivered to the same consumer.
    const last = this.batch
    if (last && last.committed === committed && last.bytes + bytes <= MAX_BATCH) {
      last.data.push(data)
      last.bytes += bytes
      return
    }
    const batch: Batch = { data: [data], bytes, committed }
    void this.order(async () => {
      if (this.batch === batch) this.batch = undefined
      const text = batch.data.join('')
      batch.data.length = 0
      try {
        await new Promise<void>(resolve => this.terminal.write(text, resolve))
        this.cache.invalidate(this)
        if (!this.closed) committed(text)
      } finally { this.pending -= batch.bytes }
    }).catch(() => { if (!this.closed) this.overflow() })
    this.batch = batch
  }

  order(run: () => void | Promise<void>): Promise<void> {
    this.batch = undefined
    const operation = this.queue.then(async () => { if (!this.closed) await run() })
    this.queue = operation.catch(() => {})
    return operation
  }

  resize(cols: number, rows: number): void {
    this.cache.invalidate(this)
    this.terminal.resize(cols, rows)
  }

  snapshot(): Snapshot {
    const cached = this.cache.get(this)
    if (cached) return cached
    let lines = initialScrollback(this.terminal)
    const palette = this.colors.snapshot()
    let screen = palette + this.serializer.serialize({ scrollback: lines })
    // The websocket limit applies to JSON, where an ESC becomes six bytes.
    while (exceedsSnapshotBudget(screen)) {
      if (lines === 0) throw new Error('Terminal screen exceeds snapshot limit')
      lines = Math.floor(lines / 2)
      screen = palette + this.serializer.serialize({ scrollback: lines })
    }
    return this.cache.store(this, { screen, truncated: lines < SCROLLBACK })
  }

  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.cache.invalidate(this)
    this.terminal.dispose()
  }
}
