// One native directory watcher serves all readers of that directory (including
// transcript discovery, the live reader and the unified-log pump). A missing
// directory follows its nearest existing ancestor until creation. There is one
// process-wide, asynchronous reconciliation clock for lost filesystem events.
import fs from 'node:fs'
import path from 'node:path'
import { periodic, type Periodic } from './periodic-timers'

interface Member {
  changed: (name?: string) => void
  reconcile: () => Promise<void>
  active: boolean
  checking: boolean
}
interface Source {
  dir: string
  members: Set<Member>
  watcher?: fs.FSWatcher
  watching?: string
  identity?: string
  connecting?: Promise<void>
  reconnect?: boolean
}
const sources = new Map<string, Source>()
const readers = new Map<Member, Source>()
let recovery = readers.entries()
let safety: Periodic | undefined

function signal(source: Source, name?: string): void {
  for (const member of source.members)
    if (member.active) {
      try {
        member.changed(name)
      } catch {
        /* One reader cannot stop the others. */
      }
    }
}

async function connect(source: Source): Promise<void> {
  source.reconnect = true
  if (source.connecting) return source.connecting
  source.connecting = (async () => {
    do {
      source.reconnect = false
      await connectOnce(source)
    } while (source.reconnect && source.members.size)
  })().finally(() => {
    source.connecting = undefined
  })
  return source.connecting
}

async function connectOnce(source: Source): Promise<void> {
  let target = source.dir
  let stat = await fs.promises.stat(target).catch(() => null)
  while (!stat?.isDirectory()) {
    const parent = path.dirname(target)
    if (parent === target) return
    target = parent
    stat = await fs.promises.stat(target).catch(() => null)
  }
  const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
  if (!source.members.size || (source.watching === target && source.identity === identity)) return
  source.watcher?.close()
  source.watching = undefined
  try {
    const watcher = fs.watch(target, { persistent: false }, (_event, name) => {
      if (!source.members.size || source.watcher !== watcher) return
      if (target !== source.dir) {
        const next = path.relative(target, source.dir).split(path.sep)[0]
        if (name && String(name) !== next) return
        void connect(source).then(() => signal(source))
      } else signal(source, name ? String(name) : undefined)
    })
    source.watcher = watcher
    source.watching = target
    source.identity = identity
    // The missing directory may have appeared before the ancestor watch was
    // installed. Probe again while that watch is live, before reconciling.
    if (target !== source.dir) source.reconnect = true
    watcher.on('error', () => {
      if (source.watcher !== watcher) return
      watcher.close()
      source.watcher = undefined
      source.watching = undefined
      void connect(source).then(() => signal(source))
    })
  } catch {
    // Reconciliation retries registration; data remains readable meanwhile.
  }
}

async function reconcile(source: Source, member: Member): Promise<void> {
  if (!member.active || member.checking) return
  member.checking = true
  // Replacing a directory can leave a native watcher attached to its old inode.
  try {
    await connect(source)
    if (member.active) await member.reconcile()
  } catch {
    /* The reader owns its error/retry policy. */
  } finally {
    member.checking = false
  }
}

export interface ActivityWatch {
  clear(): void
  close(): void
}

/** The reconciliation callback MUST use asynchronous IO. Change callbacks
 * run only on an actual native event or explicit journal/PTY notification. */
export function watchActivity(
  dir: string,
  changed: (name?: string) => void,
  check: () => Promise<void>,
): ActivityWatch {
  const key = path.resolve(dir)
  let source = sources.get(key)
  if (!source) sources.set(key, (source = { dir: key, members: new Set() }))
  const member: Member = { changed, reconcile: check, active: true, checking: false }
  source.members.add(member)
  readers.set(member, source)
  // Close the initial scan / watcher registration gap with one async probe.
  void connect(source).then(async () => {
    if (!member.active || member.checking) return
    member.checking = true
    try {
      await member.reconcile()
    } catch {
      /* Reader owns errors. */
    } finally {
      member.checking = false
    }
  })
  safety ??= periodic('files.reconcile', 10_000, () => {
    // A fixed process-wide budget, independent of the number of idle sessions.
    // Native events remain immediate. Lost events recover round-robin within
    // 10 seconds per registered reader, rather than sweeping every session.
    let next = recovery.next()
    if (next.done) {
      recovery = readers.entries()
      next = recovery.next()
    }
    if (!next.done) void reconcile(next.value[1], next.value[0])
  })
  const owner = source
  const clear = () => {
    if (!member.active) return
    member.active = false
    readers.delete(member)
    owner.members.delete(member)
    if (owner.members.size) return
    owner.watcher?.close()
    owner.watcher = undefined
    sources.delete(key)
    if (!sources.size) {
      safety?.clear()
      safety = undefined
    }
  }
  return { clear, close: clear }
}

/** Known write, hook or PTY progress: the same signal as a filesystem event. */
export function notifyFileActivity(dir: string): void {
  const source = sources.get(path.resolve(dir))
  if (source) signal(source)
}

export function fileActivityCounts() {
  let readers = 0
  let watchers = 0
  for (const source of sources.values()) {
    readers += source.members.size
    if (source.watcher) watchers++
  }
  return { readers, watchers, reconciliationTimers: safety ? 1 : 0 }
}
