import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

/** Another store can write the same record: a name of its own for every write
 *  keeps one from publishing or removing the other's file. */
export const temporaryName = (file: string) => `${file}.${process.pid}.${randomUUID()}.tmp`

/** A write lasts moments; what is older was left by a process that stopped. */
const ABANDONED_MS = 3_600_000

/** The names in the store's directory, created if missing, without abandoned writes. */
export async function openTaskDirectory(directory: string): Promise<string[]> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const names = await fs.readdir(directory)
  for (const name of names) {
    if (!/^[a-f0-9-]{36}\.json\.(.+\.)?tmp$/.test(name)) continue
    const file = path.join(directory, name)
    try {
      if (Date.now() - (await fs.stat(file)).mtimeMs > ABANDONED_MS) await unlinkIfPresent(file)
    } catch {
      // Finished meanwhile, or not removable now; the next start tries again.
    }
  }
  return names
}

export async function unlinkIfPresent(file: string) {
  try {
    await fs.unlink(file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}

async function writeTemporary(file: string, text: string) {
  const handle = await fs.open(file, 'w', 0o600)
  try {
    await handle.writeFile(text)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** The temporary payload is invisible to recovery. Neither publish nor
 * roll back until both it and the owner's reservation have finished. */
export async function prepareTask(file: string, text: string, reservation: Promise<void>) {
  return awaitBoth(reservation, writeTemporary(file, text))
}

/** A failed write must not trigger cleanup while its sibling still uses the files. */
export async function awaitBoth(first: Promise<void>, second: Promise<void>) {
  const results = await Promise.allSettled([first, second])
  for (const result of results) if (result.status === 'rejected') throw result.reason
}

async function readTask(directory: string, name: string, limit: number) {
  const file = path.join(directory, name)
  try {
    const size = (await fs.stat(file)).size
    const text = size > limit ? '' : await fs.readFile(file, 'utf8')
    return { name, file, size, text }
  } catch (error) {
    return { name, file, error }
  }
}

/** Bound concurrent payloads and keep directory order for admission. */
export async function* taskFiles(directory: string, names: Set<string>, limit: number) {
  let batch: ReturnType<typeof readTask>[] = []
  for (const name of names) {
    batch.push(readTask(directory, name, limit))
    if (batch.length === 4) {
      yield* await Promise.all(batch)
      batch = []
    }
  }
  if (batch.length) yield* await Promise.all(batch)
}
