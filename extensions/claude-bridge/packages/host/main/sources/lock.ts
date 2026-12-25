// One transfer at a time in Bridge's folder: two windows of KaminIDE, or it and
// a workspace host, may be asked for one at the same time.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { bridgeHome } from '../bridge-home'

const BEAT_MS = 2_000
/** The holder says every BEAT_MS that it is alive; one that died does not. */
const DEAD_MS = 20_000

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code

export async function withSourcesLock<T>(run: () => Promise<T>): Promise<T> {
  const file = path.join(bridgeHome().root, 'sources.lock')
  const mine = randomUUID()
  const held = () => { try { return fs.readFileSync(file, 'utf8') === mine } catch { return false } }
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  const since = Date.now()
  for (;;) {
    try {
      fs.writeFileSync(file, mine, { flag: 'wx', mode: 0o600 })
      break
    } catch (error) {
      // Windows answers so while the other holder removes the file.
      if (!['EEXIST', 'EPERM', 'EBUSY'].includes(errorCode(error) ?? '')) throw error
      const stat = fs.statSync(file, { throwIfNoEntry: false })
      if (stat && Date.now() - stat.mtimeMs > DEAD_MS) fs.rmSync(file, { force: true })
      else if (!stat && Date.now() - since > DEAD_MS) throw error // No holder: the folder itself refuses.
      else await sleep(200)
    }
  }
  const beat = setInterval(() => { if (held()) fs.utimesSync(file, new Date(), new Date()) }, BEAT_MS)
  try { return await run() } finally {
    clearInterval(beat)
    if (held()) fs.rmSync(file, { force: true })
  }
}
