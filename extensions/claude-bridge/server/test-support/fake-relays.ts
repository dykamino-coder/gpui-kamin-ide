import fs from 'node:fs'
import path from 'node:path'
import { vi } from 'vitest'

/** Only children whose PID the fixture recorded in its unique home. */
export async function stopRecordedRelays(root: string) {
  let ledgers: string[]
  try {
    ledgers = fs
      .readdirSync(root, { recursive: true })
      .map(String)
      .filter((name) => /^fake-relay-\d+\.pid$/.test(path.basename(name)))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  for (const name of ledgers) {
    // writeFileSync exposes an empty file before its write completes. The
    // filename already records the PID, even if teardown interrupts the writer.
    const pid = Number(/^fake-relay-(\d+)\.pid$/.exec(path.basename(String(name)))![1])
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid fake relay PID')
    try {
      process.kill(pid)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
    await vi.waitFor(() => {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
        throw error
      }
      throw new Error(`Recorded fake relay ${pid} is still alive`)
    })
  }
}
