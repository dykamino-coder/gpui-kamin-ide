import fs from 'node:fs'
import path from 'node:path'

/** What `where <command>` prints first, found without starting it: the current
 *  directory, then each `PATH` entry in order, trying the `PATHEXT` extensions
 *  in order (a command that already has one of them is also tried as is).
 *
 *  Starting `where.exe` took 130–250 ms per lookup with a 70-entry `PATH`, and
 *  a slow start hit its 5 s cap, which the first session waited for. One stat
 *  per candidate is no better on such a machine (~2.5 ms each under file
 *  system filters), so each directory is listed once, all in parallel
 *  (~5 ms for 70 entries), and the names are matched in memory. */
export async function whereOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  list: ListFiles = listFiles,
  cwd: string = process.cwd(),
): Promise<string | null> {
  if (!command || /[\\/:*?"<>|]/.test(command)) return null
  const pathext = (envValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter(Boolean)
  const lower = command.toLowerCase()
  const names = [...(pathext.some((ext) => lower.endsWith(ext)) ? [lower] : []), ...pathext.map((ext) => lower + ext)]
  const dirs = [cwd, ...(envValue(env, 'PATH') ?? '').split(';')]
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
  // Start together, consume in PATH order. A slow directory after a match
  // must not delay the launch. Resolve each listing to just its best match.
  const matches = [...new Set(dirs)].map(async dir => {
    const entries = await sharedListing(list, dir)
    let best = names.length
    let found: string | undefined
    for (const entry of entries) {
      const rank = names.indexOf(entry.toLowerCase())
      if (rank < 0 || rank >= best) continue
      found = entry
      best = rank
      if (!best) break
    }
    return found === undefined ? null : path.win32.join(dir, found)
  })
  for (const match of matches) {
    const result = await match
    if (result) return result
  }
  return null
}

type ListFiles = (dir: string) => Promise<string[]>
const pending = new WeakMap<ListFiles, Map<string, Promise<string[]>>>()

function sharedListing(list: ListFiles, dir: string): Promise<string[]> {
  let paths = pending.get(list)
  if (!paths) pending.set(list, paths = new Map())
  const key = path.win32.resolve(dir)
  const active = paths.get(key)
  if (active) return active
  const task = Promise.resolve().then(() => list(dir)).catch(() => []).finally(() => paths.delete(key))
  paths.set(key, task)
  return task
}

/** Windows environment names are case-insensitive (`Path` vs `PATH`). */
function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name]
  const key = Object.keys(env).find((k) => k.toUpperCase() === name)
  return key === undefined ? undefined : env[key]
}

/** Names of the files (and links) in `dir`; `where` never prints a directory. */
async function listFiles(dir: string): Promise<string[]> {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true })
  return entries.filter((e) => !e.isDirectory()).map((e) => e.name)
}
