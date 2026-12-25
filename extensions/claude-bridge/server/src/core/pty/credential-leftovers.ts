// The Claude CLI saves its sign-in through a temporary file next to it and
// renames that into place. A CLI ended between the two leaves the temporary
// file, a full copy of the credentials, for good. Only names and dates are
// looked at here: no file is ever opened.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { infoLog, warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'

const { setInterval } = registeredTimers('core.pty.credential-leftovers')

const LEFTOVER = /^\.credentials\.json\.tmp\.[0-9a-f]+$/
/** A save takes milliseconds: a file this old belongs to no running CLI. */
const MIN_AGE_MS = 60 * 60_000
const INTERVAL_MS = 24 * 60 * 60_000

/** Removes the leftovers of one CLI home; how many went. */
export async function removeCredentialLeftovers(directory: string, now = Date.now()): Promise<number> {
  const names = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') warnLog('Could not list the Claude home', { error: error.code })
    return []
  })
  let removed = 0
  for (const name of names) {
    if (!LEFTOVER.test(name)) continue
    const file = path.join(directory, name)
    try {
      const stat = await fs.lstat(file)
      if (!stat.isFile() || now - stat.mtimeMs < MIN_AGE_MS) continue
      await fs.unlink(file)
      removed++
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (code !== 'ENOENT') warnLog('Could not remove a leftover credentials file', { error: code })
    }
  }
  if (removed) infoLog('Removed leftover credentials files of ended CLIs', { removed })
  return removed
}

/** At server start and once a day. Only in Bridge's container: elsewhere the
 *  Claude home is a person's own, and so are the files in it. */
export function startCredentialCleanup(env: NodeJS.ProcessEnv = process.env): void {
  if (env.BRIDGE_CONTAINER !== '1') return
  const directory = env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), '.claude')
  void removeCredentialLeftovers(directory)
  setInterval(() => void removeCredentialLeftovers(directory), INTERVAL_MS).unref()
}
