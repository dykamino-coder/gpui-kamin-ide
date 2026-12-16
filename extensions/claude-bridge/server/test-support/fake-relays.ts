import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'

/** Only children whose PID the fixture recorded in its unique home. */
export async function stopRecordedRelays(root: string) {
  const ledgers = fs.readdirSync(root, { recursive: true }).filter((name) => /fake-relay-\d+\.pid$/.test(String(name)))
  for (const name of ledgers) {
    let pid: number
    try {
      pid = Number(fs.readFileSync(path.join(root, String(name)), 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid fake relay PID')
    try {
      process.kill(pid)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
    await expect
      .poll(() => {
        try {
          process.kill(pid, 0)
          return true
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
          throw error
        }
      })
      .toBe(false)
  }
}
