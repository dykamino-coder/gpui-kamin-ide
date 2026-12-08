// What the Claude CLI and Bridge keep of one native conversation in the shared
// Claude home besides its transcript: the transcript's side files (repair
// backups `<id>.jsonl.bak-*`, navigation state), its subagent and tool-result
// directory `<id>/`, the CLI's `session-env/<id>`, the agent team the CLI
// names after the conversation, and its lines in the prompt history.
// Deletion of a conversation removes them (session-core.ts).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { slugDirOf } from '../conversation/native-paths'
import { forgetDigest } from '../engine/transcript-digest'

const NATIVE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const PASTE_HASH = /^[0-9a-f]{8,128}$/

function claudeHome(): string {
  return path.join(os.homedir(), '.claude')
}

function isPlainDirectory(dir: string): boolean {
  try {
    const stat = fs.lstatSync(dir)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

/** Every file of one native conversation outside its session directory. A
 *  link is removed as a link: nothing it points to is entered. */
export function removeNativeTraces(settingsDir: string, nativeId: string): void {
  if (!NATIVE_ID.test(nativeId)) return
  const slugDir = slugDirOf(settingsDir)
  if (isPlainDirectory(slugDir)) {
    const transcript = `${nativeId}.jsonl`
    for (const name of fs.readdirSync(slugDir)) {
      if (name !== nativeId && name !== transcript && !name.startsWith(`${transcript}.`)) continue
      const file = path.join(slugDir, name)
      fs.rmSync(file, { recursive: isPlainDirectory(file), force: true })
      if (name === transcript) forgetDigest(file)
    }
    // The slug directory is the session directory's; once empty it is a leftover.
    if (fs.readdirSync(slugDir).length === 0) fs.rmdirSync(slugDir)
  }
  const home = claudeHome()
  fs.rmSync(path.join(home, 'session-env', nativeId), { recursive: true, force: true })
  // The CLI names a conversation's agent team `session-<first 8 characters>`;
  // a prefix is not an identity, so only the team whose lead is this
  // conversation goes, with its task list.
  const team = `session-${nativeId.slice(0, 8)}`
  const teamDir = path.join(home, 'teams', team)
  if (isPlainDirectory(teamDir) && teamLead(teamDir) === nativeId) {
    fs.rmSync(path.join(home, 'tasks', team), { recursive: true, force: true })
    fs.rmSync(teamDir, { recursive: true, force: true })
  }
}

function teamLead(teamDir: string): string | undefined {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(teamDir, 'config.json'), 'utf8')) as { leadSessionId?: unknown }
    return typeof config.leadSessionId === 'string' ? config.leadSessionId : undefined
  } catch {
    return undefined
  }
}

/** The Claude CLI's prompt history keeps every submitted prompt with its
 *  conversation id; the prompts of these conversations go, and the pasted
 *  texts only they referenced. */
export function purgePromptHistory(nativeIds: Iterable<string>): void {
  const ids = new Set([...nativeIds].filter((id) => NATIVE_ID.test(id)))
  if (ids.size === 0) return
  const home = claudeHome()
  const dropped = rewriteJsonLines(path.join(home, 'history.jsonl'), [...ids], (entry) => {
    const id = (entry as { sessionId?: unknown }).sessionId
    return typeof id === 'string' && ids.has(id)
  })
  if (!dropped) return
  const hashes = new Set(dropped.removed.flatMap(pasteHashes))
  for (const hash of hashes) {
    if (dropped.kept.some((line) => line.includes(hash))) continue
    fs.rmSync(path.join(home, 'paste-cache', `${hash}.txt`), { force: true })
  }
}

function pasteHashes(line: string): string[] {
  try {
    const pasted = (JSON.parse(line) as { pastedContents?: unknown }).pastedContents
    if (!pasted || typeof pasted !== 'object') return []
    return Object.values(pasted).flatMap((paste) => {
      const hash = (paste as { contentHash?: unknown } | null)?.contentHash
      return typeof hash === 'string' && PASTE_HASH.test(hash) ? [hash] : []
    })
  } catch {
    return []
  }
}

/** Rewrites an append-only JSON-lines file without the entries `drop`
 *  matches. Only lines containing one of `needles` are parsed. The file
 *  other processes append to is replaced only when it did not change while
 *  it was read; a file that keeps changing fails the deletion, which can be
 *  repeated. Null when nothing was dropped. */
export function rewriteJsonLines(
  file: string,
  needles: readonly string[],
  drop: (entry: unknown) => boolean,
): { removed: string[]; kept: string[] } | null {
  for (let attempt = 0; attempt < 5; attempt++) {
    let before: fs.Stats
    try {
      before = fs.statSync(file)
    } catch {
      return null
    }
    const kept: string[] = []
    const removed: string[] = []
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      let matches = false
      if (needles.some((needle) => line.includes(needle))) {
        try {
          matches = drop(JSON.parse(line))
        } catch {
          matches = false
        }
      }
      ;(matches ? removed : kept).push(line)
    }
    if (removed.length === 0) return null
    const temporary = `${file}.${String(process.pid)}-${String(attempt)}.deleting`
    fs.writeFileSync(temporary, kept.join('\n'), { mode: before.mode & 0o777 })
    const after = fs.statSync(file)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      fs.rmSync(temporary, { force: true })
      continue
    }
    try {
      fs.renameSync(temporary, file)
    } catch (error) {
      fs.rmSync(temporary, { force: true })
      throw error
    }
    return { removed, kept }
  }
  throw new Error(`${path.basename(file)} kept changing during the deletion; try again.`)
}
