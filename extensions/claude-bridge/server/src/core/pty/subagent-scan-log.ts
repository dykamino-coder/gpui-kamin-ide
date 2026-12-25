// The subagent scan runs on every transcript change of every watcher (a live
// session, an opening's preview). Its log line says what changed: a directory
// that is missing, appeared, or holds another number of child journals. One
// state per directory, shared by every watcher of it.

const MAX_DIRS = 1000
const states = new Map<string, string>()

/** Logs `text` unless it is the directory's state already logged. */
export function logSubagentScan(dir: string, text: string, log: (line: string) => void = console.log): void {
  if (states.get(dir) === text) return
  states.delete(dir)
  states.set(dir, text)
  if (states.size > MAX_DIRS) states.delete(states.keys().next().value as string)
  log(`[subagent] ${text}`)
}
