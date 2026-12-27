import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises'

type Write = () => Promise<void>
interface Job {
  run: Write
  group?: unknown
  done: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}

const queues = new Map<string, Job[]>()

/** Only consecutive snapshots covering the same state can share a commit.
 * Omit group for a transaction that must run even if another follows. */
export function enqueueState(file: string, run: Write, group?: unknown, delayMs = 0): Promise<void> {
  const key = path.resolve(file)
  let jobs = queues.get(key)
  if (!jobs) {
    jobs = []
    queues.set(key, jobs)
    const start = () => void drain(key, jobs!)
    if (delayMs) setTimeout(start, delayMs)
    else queueMicrotask(start)
  }
  const last = jobs.at(-1)
  if (last && group !== undefined && last.group === group) {
    last.run = run
    return last.done
  }
  let resolve!: () => void, reject!: (error: unknown) => void
  const done = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  jobs.push({ run, group, done, resolve, reject })
  return done
}

const active = new Map<string, Promise<void>>()
async function drain(key: string, jobs: Job[]): Promise<void> {
  while (jobs.length) {
    const job = jobs.shift()!
    active.set(key, job.done)
    try { await job.run(); job.resolve() } catch (error) { job.reject(error) }
    // Let commit observers publish or roll back before taking the next snapshot.
    await Promise.resolve()
  }
  active.delete(key)
  queues.delete(key)
}

export async function flushStateWrites(timeout = 8000): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeout) })
  try {
    while (queues.size) {
      const pending = [...active.values(), ...Array.from(queues.values(), jobs => jobs.at(-1)?.done)]
      if (!await Promise.race([Promise.allSettled(pending), deadline])) {
        console.warn('[bridge] Timed out waiting for state writes')
        return false
      }
    }
    return true
  } finally { clearTimeout(timer) }
}

export async function syncParent(file: string): Promise<void> {
  if (process.platform === 'win32') return
  const directory = await fs.open(path.dirname(file), 'r')
  try { await directory.sync() } finally { await directory.close() }
}

/** Run inside the path's queue. Each process owns only its exclusive temp. */
export async function replaceFile(file: string, data: string | AsyncIterable<string>, durable = true, createDirectory = true): Promise<void> {
  if (createDirectory) await fs.mkdir(path.dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  const handle = await fs.open(temp, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(data)
      if (durable) await handle.sync()
    } finally { await handle.close() }
    // Windows can deny replacement while a reader has the destination open.
    // Keep this queue position and the already synced temp for bounded retries.
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temp, file); break }
      catch (error) {
        if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM' || attempt >= 4) throw error
        await delay(8 * 2 ** attempt)
      }
    }
  } catch (error) {
    await fs.unlink(temp).catch(() => {})
    throw error
  }
  if (durable) await syncParent(file)
}

// Host state consists of JSON records and arrays. Bound both escaping a
// single large prompt and the number of small fields processed per turn.
function* pieces(value: unknown, indent: string, prefix = ''): Generator<string> {
  if (typeof value === 'string' && value.length > 16384) {
    yield '"'
    for (let i = 0; i < value.length;) {
      let end = i + 16384
      if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1]!)) end--
      yield JSON.stringify(value.slice(i, end)).slice(1, -1)
      i = end
    }
    yield '"'
  } else if (value === null || typeof value !== 'object') {
    yield JSON.stringify(value) ?? 'null'
  } else {
    const array = Array.isArray(value)
    const next = prefix + indent
    const newline = indent ? '\n' : ''
    yield array ? '[' : '{'
    let first = true
    if (array) {
      for (const item of value) {
        yield (first ? '' : ',') + newline + next
        first = false
        yield* pieces(item, indent, next)
      }
    } else {
      for (const key of Object.keys(value)) {
        const item = (value as Record<string, unknown>)[key]
        if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue
        yield (first ? '' : ',') + newline + next + JSON.stringify(key) + (indent ? ': ' : ':')
        first = false
        yield* pieces(item, indent, next)
      }
    }
    if (!first) yield newline + prefix
    yield array ? ']' : '}'
  }
}

export async function* jsonChunks(value: unknown, pretty = false): AsyncGenerator<string> {
  let chunk = '', count = 0
  for (const piece of pieces(value, pretty ? '  ' : '')) {
    chunk += piece
    if (chunk.length < 65536 && ++count < 4096) continue
    yield chunk
    chunk = ''
    count = 0
    await yieldTurn()
  }
  if (chunk) yield chunk
}
