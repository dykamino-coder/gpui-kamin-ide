// Capacity admission and durable receipts are independent of native formats.
// A driver owns writing/compacting; this coordinator never summarizes history.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { NativeCapacity } from '../engine/native-capacity'
import { nativePortionLimit } from '../engine/native-capacity'
import type { NativeSession } from './continuation'
import type { LogItem } from './unified-log'

export class NativeDeliveryRefused extends Error {
  constructor(message: string) {
    super(`Native history delivery refused: ${message}`)
    this.name = 'NativeDeliveryRefused'
  }
}

export interface NativeCompactionReceipt {
  /** Context retained AFTER completion, not the input usage of the compact request. */
  retainedTokens: number
}

export interface NativeDeliveryProgress {
  target: NativeSession
  accepted: number
  total: number
  phase: 'delivery' | 'compaction'
}

export interface NativeDeliveryServices {
  signal?: AbortSignal
  progress?(progress: NativeDeliveryProgress): void
  compact?(target: NativeSession): Promise<NativeCompactionReceipt>
}

const services = new AsyncLocalStorage<NativeDeliveryServices>()
export function withNativeDelivery<T>(scope: NativeDeliveryServices, run: () => Promise<T>): Promise<T> {
  return services.run(scope, run)
}
export function nativeDeliveryServices(): NativeDeliveryServices | undefined {
  return services.getStore()
}

interface DeliveryReceipt {
  version: 1
  accountedTo: number
  contextTokens: number
  /** Unified-log boundary through which existing native context was counted. */
  observedTo: number
  compacting?: true
}

export function nativeDeliveryReceiptFile(dir: string, target: NativeSession): string {
  const key = createHash('sha256').update(`${target.engine}\0${target.settingsDir}\0${target.nativeId}`).digest('hex')
  return path.join(dir, 'native-delivery', `${key}.json`)
}

/** Only call after the driver has confirmed deletion of the native store. */
export function forgetNativeDelivery(dir: string, target: NativeSession): void {
  fs.rmSync(nativeDeliveryReceiptFile(dir, target), { force: true })
}

export function readNativeDeliveryReceipt(dir: string, target: NativeSession): DeliveryReceipt | undefined {
  const file = nativeDeliveryReceiptFile(dir, target)
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  const receipt = JSON.parse(raw) as DeliveryReceipt
  if (
    receipt.version !== 1 ||
    !Number.isSafeInteger(receipt.accountedTo) ||
    receipt.accountedTo < 0 ||
    !Number.isSafeInteger(receipt.contextTokens) ||
    receipt.contextTokens < 0 ||
    !Number.isSafeInteger(receipt.observedTo) ||
    receipt.observedTo < 0 ||
    (receipt.compacting !== undefined && receipt.compacting !== true)
  )
    throw new NativeDeliveryRefused('invalid native delivery receipt')
  return receipt
}

function save(dir: string, target: NativeSession, receipt: DeliveryReceipt): void {
  const file = nativeDeliveryReceiptFile(dir, target)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600)
    try {
      fs.writeFileSync(fd, `${JSON.stringify(receipt)}\n`)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

/** Keep a call and all its results in the same portion, including nested calls. */
function units(items: readonly LogItem[]): LogItem[][] {
  const pending = new Set<string>()
  const out: LogItem[][] = []
  let unit: LogItem[] = []
  for (const item of items) {
    unit.push(item)
    const content = item.entry.message?.content
    if (Array.isArray(content))
      for (const block of content) {
        if (block.type === 'tool_use' && block.id) pending.add(block.id)
        if (block.type === 'tool_result') pending.delete(block.tool_use_id)
      }
    if (!pending.size) {
      out.push(unit)
      unit = []
    }
  }
  if (unit.length) out.push(unit)
  return out
}

interface DeliveryOptions extends NativeDeliveryServices {
  dir: string
  target: NativeSession
  capacity: NativeCapacity
  items: readonly LogItem[]
  /** Existing native context not included in `items`. Only count new rows on
   * retry: compacted context must not be replaced by the full old history. */
  existing?: { to: number; tokensSince(from: number): number }
  estimate(item: LogItem): number
  write(items: readonly LogItem[]): Promise<void>
}

/** All refusals knowable from capacity are checked before the first native write.
 * A receipt advances only after write ACK; interrupted writes repeat with the
 * same native IDs. An uncertain compaction is never automatically repeated. */
export async function deliverNativePortions(options: DeliveryOptions): Promise<void> {
  const { dir, target, capacity, estimate, write, signal, progress, compact } = options
  const limit = nativePortionLimit(capacity)
  if (limit === null)
    throw new NativeDeliveryRefused(`the selected model ${target.model ?? '(default)'} has no known input window`)
  signal?.throwIfAborted()
  const receipt = readNativeDeliveryReceipt(dir, target) ?? {
    version: 1 as const,
    accountedTo: options.items[0]?.offset ?? 0,
    contextTokens: 0,
    observedTo: 0,
  }
  if (receipt.compacting) throw new NativeDeliveryRefused('unconfirmed compaction; inspect the target before retrying')
  if (options.existing && options.existing.to < receipt.observedTo)
    throw new NativeDeliveryRefused('the conversation is shorter than the saved delivery receipt')
  const existingTokens = options.existing?.tokensSince(receipt.observedTo) ?? 0
  if (!Number.isSafeInteger(existingTokens) || existingTokens < 0)
    throw new NativeDeliveryRefused('invalid existing native context measurement')
  receipt.contextTokens += existingTokens
  receipt.observedTo = options.existing?.to ?? receipt.observedTo
  const remaining = options.items.filter((item) => item.end > receipt.accountedTo)
  const groups = units(remaining).map((items) => ({
    items,
    tokens: items.reduce((sum, item) => sum + estimate(item), 0),
  }))
  if (groups.some(({ tokens }) => !Number.isSafeInteger(tokens) || tokens < 0 || tokens > limit))
    throw new NativeDeliveryRefused(
      `an indivisible message/tool exchange exceeds the input allowance of ${limit} tokens`,
    )
  const totalTokens = groups.reduce((sum, group) => sum + group.tokens, receipt.contextTokens)
  if (totalTokens > limit && (capacity.compact !== 'command' || !compact))
    throw new NativeDeliveryRefused(
      `history needs about ${totalTokens} tokens, allowance ${limit}; acknowledged native compaction is unavailable`,
    )
  save(dir, target, receipt)
  let accepted = options.items.length - remaining.length
  const report = (phase: NativeDeliveryProgress['phase']) =>
    progress?.({ target, accepted, total: options.items.length, phase })
  report('delivery')
  // Model changes must also check an already delivered / empty delta.
  while (groups.length || receipt.contextTokens > limit) {
    signal?.throwIfAborted()
    if (receipt.contextTokens + (groups[0]?.tokens ?? 0) > limit) {
      report('compaction')
      receipt.compacting = true
      save(dir, target, receipt)
      const outcome = await compact!(target)
      if (!Number.isSafeInteger(outcome.retainedTokens) || outcome.retainedTokens < 0)
        throw new NativeDeliveryRefused('compaction completed without a measured retained context')
      receipt.contextTokens = outcome.retainedTokens
      delete receipt.compacting
      save(dir, target, receipt)
      signal?.throwIfAborted()
      if (receipt.contextTokens + (groups[0]?.tokens ?? 0) > limit)
        throw new NativeDeliveryRefused(
          `compaction retained ${receipt.contextTokens} tokens; the next complete exchange still does not fit`,
        )
    }
    if (!groups.length) break
    const portion: LogItem[] = []
    let tokens = 0
    while (groups.length && receipt.contextTokens + tokens + groups[0]!.tokens <= limit) {
      const group = groups.shift()!
      portion.push(...group.items)
      tokens += group.tokens
    }
    signal?.throwIfAborted()
    await write(portion)
    receipt.contextTokens += tokens
    receipt.accountedTo = portion.at(-1)!.end
    save(dir, target, receipt)
    accepted += portion.length
    report('delivery')
  }
}
