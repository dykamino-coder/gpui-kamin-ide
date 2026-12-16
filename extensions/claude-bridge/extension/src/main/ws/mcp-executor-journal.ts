// The durable task journal (@kamin/bridge-client/host) on this host's disk:
// synced exclusive writes in the profile's state folder.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { McpExecutorJournal as Journal, type JournalStore } from '@kamin/bridge-client/host'
import { bridgeStatePath } from '../bridge-state'

export { EXECUTOR_LIMITS, type ExecutionClaim } from '@kamin/bridge-client/host'

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === 'win32') return
  const handle = await fs.open(directory, 'r')
  try { await handle.sync() } finally { await handle.close() }
}

/** Staging files of writers that are gone. A live writer keeps its own. */
async function removeAbandonedWrites(directory: string): Promise<void> {
  for (const name of await fs.readdir(directory)) {
    const temporary = /^(?:identity|[a-f0-9]{64})\.json\.(?:(\d+)\.)?[a-f0-9-]{36}\.tmp$/.exec(name)
    if (!temporary) continue
    if (temporary[1]) {
      try { process.kill(Number(temporary[1]), 0); continue } catch (error) {
        // Another live writer keeps its staging file. Permission denial is
        // also evidence of a live process; other failures reach the caller.
        if ((error as NodeJS.ErrnoException).code === 'EPERM') continue
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
    // Pre-PID staging names have no recoverable owner. They cannot be a
    // receipt: only the exclusively published final key authorizes work.
    await fs.unlink(path.join(directory, name)).catch((error) => { if (!missing(error)) throw error })
  }
}

export function nodeJournalStore(directory: string): JournalStore {
  return {
    open: async () => {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      await removeAbandonedWrites(directory)
    },
    list: () => fs.readdir(directory),
    read: async (name) => {
      try { return await fs.readFile(path.join(directory, name), 'utf8') } catch (error) {
        if (missing(error)) return undefined
        throw error
      }
    },
    size: async (name) => {
      try { return (await fs.stat(path.join(directory, name))).size } catch (error) {
        if (missing(error)) return undefined
        throw error
      }
    },
    write: async (name, json, exclusive) => {
      const target = path.join(directory, name)
      const temporary = target + '.' + process.pid + '.' + randomUUID() + '.tmp'
      let renamed = false
      const file = await fs.open(temporary, 'wx', 0o600)
      try {
        try { await file.writeFile(json); await file.sync() } finally { await file.close() }
        if (exclusive) {
          // Publish a complete, synced receipt without replacing another process's
          // claim. A random temporary file alone does not exclude other hosts.
          try { await fs.link(temporary, target) } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
            throw error
          }
        } else {
          await fs.rename(temporary, target)
          renamed = true
        }
        await syncDirectory(directory)
        return true
      } finally {
        if (!renamed) await fs.unlink(temporary).catch((error) => { if (!missing(error)) throw error })
      }
    },
    remove: async (name) => {
      await fs.unlink(path.join(directory, name)).catch((error) => { if (!missing(error)) throw error })
      await syncDirectory(directory)
    },
    hash: (text) => createHash('sha256').update(text).digest('hex'),
    uuid: () => randomUUID(),
    byteLength: (text) => Buffer.byteLength(text),
  }
}

/** The journal in a directory of this host. */
export class McpExecutorJournal extends Journal {
  constructor(directory: string, now = Date.now) {
    super(nodeJournalStore(directory), now)
  }
}

const journals = new Map<string, McpExecutorJournal>()
export function mcpExecutorJournal(): McpExecutorJournal {
  const directory = bridgeStatePath('mcp-executor')
  let journal = journals.get(directory)
  if (!journal) { journal = new McpExecutorJournal(directory); journals.set(directory, journal) }
  return journal
}
