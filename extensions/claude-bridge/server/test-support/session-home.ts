import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { stopRecordedRelays } from './fake-relays'

// ConPTY may briefly retain a handle after shutdown. Retry the whole fixture
// asynchronously so close callbacks run and nested files share one budget.
// EBADF: the home guard looked up a folder that went away meanwhile.
export async function removeSessionHome(home: string): Promise<void> {
  if (
    path.dirname(home) !== path.resolve(tmpdir()) ||
    !/^(?:(?:codex|switch|agy)-e2e-|s-)[a-zA-Z0-9]{6}$/.test(path.basename(home))
  )
    throw new Error('Unexpected session fixture directory')
  // Preserve the fixture's ownership ledgers until every recorded child exits.
  await stopRecordedRelays(home)
  const deadline = performance.now() + 4000
  for (let wait = 25; ; wait = Math.min(400, wait * 2)) {
    try {
      await rm(home, { recursive: true, force: true })
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (
        !code ||
        !['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES', 'EBADF'].includes(code) ||
        performance.now() + wait > deadline
      )
        throw error
      await delay(wait)
    }
  }
}
