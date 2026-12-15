import path from 'node:path'

type Mode = 'read' | 'write'
interface Waiter {
  mode: Mode
  grant: () => void
}

interface FileAccess {
  writer: boolean
  readers: number
  queue: Set<Waiter>
}

const active = new Map<string, FileAccess>()

function acquire(access: FileAccess, mode: Mode) {
  if (mode === 'write') access.writer = true
  else access.readers++
}

// Only consecutive readers may share a turn. Reserve each slot synchronously
// before waking its caller so a new writer cannot overtake a granted read.
function drain(access: FileAccess) {
  if (access.writer) return
  for (const waiter of access.queue) {
    if (waiter.mode === 'write' && access.readers) break
    access.queue.delete(waiter)
    acquire(access, waiter.mode)
    waiter.grant()
    if (waiter.mode === 'write') break
  }
}

function wait(access: FileAccess, mode: Mode, signal?: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const waiter = {
      mode,
      grant() {
        signal?.removeEventListener('abort', cancel)
        resolve(true)
      },
    }
    function cancel() {
      if (!access.queue.delete(waiter)) return
      resolve(false)
      drain(access)
    }
    access.queue.add(waiter)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

/** Order operations on one resolved path inside this host. Adjacent reads
 *  can run together, but an Edit owns its whole read-modify-write cycle.
 *  This does not lock other processes or resolve hard links. */
export async function withPathAccess<T>(
  file: string,
  mode: Mode,
  task: () => Promise<T>,
  cancel?: { signal: AbortSignal; result: () => T },
): Promise<T> {
  const signal = cancel?.signal
  if (cancel?.signal.aborted) return cancel.result()
  const key = pathKey(file)
  let access = active.get(key)
  if (!access) {
    access = { writer: false, readers: 0, queue: new Set() }
    active.set(key, access)
  }
  if (access.writer || access.queue.size || (mode === 'write' && access.readers)) {
    if (!(await wait(access, mode, signal))) return cancel!.result()
  } else acquire(access, mode)
  try {
    if (cancel?.signal.aborted) return cancel.result()
    return await task()
  } finally {
    if (mode === 'write') access.writer = false
    else access.readers--
    if (access.queue.size) drain(access)
    if (!access.writer && !access.readers) active.delete(key)
  }
}

function pathKey(file: string) {
  const absolute = path.resolve(file)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

// Reserve both queues synchronously. Taking the second slot after awaiting
// the first would allow a later read of the destination to jump the rename.
export async function withRenameAccess<T>(from: string, to: string, task: () => Promise<T>): Promise<T> {
  if (pathKey(from) === pathKey(to)) return withPathAccess(from, 'write', task)
  let ready!: () => void
  let release!: () => void
  const acquired = new Promise<void>((resolve) => {
    ready = resolve
  })
  const done = new Promise<void>((resolve) => {
    release = resolve
  })
  const source = withPathAccess(from, 'write', () => {
    ready()
    return done
  })
  try {
    return await withPathAccess(to, 'write', async () => {
      await acquired
      return task()
    })
  } finally {
    release()
    await source
  }
}
