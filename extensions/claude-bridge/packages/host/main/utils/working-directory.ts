// One rule for the directory client-side work runs in: hooks, shell tools, file
// tools with relative paths, plugin monitors, connectors of a project. A chat
// without a folder works in the home directory. A chat whose folder is not there
// works nowhere until it is back: what was meant for the project (`rm -rf build`)
// must never run in another place.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export class MissingFolder extends Error {
  constructor(folder: string) {
    super(`The folder ${folder} is not there: it may be deleted, moved or on a disk that is not connected. ` +
      'Nothing was run or changed, here or in another folder. Until it is back only full paths to files work.')
  }
}

/** First candidate that is an existing directory on this host. */
export function firstDirectory(...candidates: Array<string | null | undefined>): string | undefined {
  return candidates.find((candidate): candidate is string => {
    if (typeof candidate !== 'string' || !candidate.trim()) return false
    try { return fs.statSync(candidate).isDirectory() } catch { return false }
  })
}

/** The given folder, or home when none is given. Looked up at each call, so a
 *  folder that came back works again at once. Throws when it is not there. */
export function resolveWorkingDirectory(folder: string | null | undefined): string {
  if (!folder?.trim()) return os.homedir()
  const found = firstDirectory(folder)
  if (!found) throw new MissingFolder(folder)
  return found
}

/** Absolute path for a tool argument. An absolute path is returned unchanged;
 * a relative one is resolved against the working directory chosen above, not
 * against the directory of the host process. */
export function resolveToolPath(target: string, workingDirectory?: string | null): string {
  if (path.isAbsolute(target)) return target
  return path.resolve(resolveWorkingDirectory(workingDirectory), target)
}