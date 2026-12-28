// What the Claude CLI and Bridge keep of one native conversation in the shared
// Claude home besides its transcript: the transcript's side files (repair
// backups `<id>.jsonl.bak-*`, navigation state), its subagent and tool-result
// directory `<id>/`, the CLI's `session-env/<id>`, the agent team the CLI
// names after the conversation, and its lines in the prompt history.
// Deletion of a conversation removes them (session-core.ts); the transcript
// itself goes last there, since it is what lets a repeated deletion find the
// conversation.

import { absent } from '../utils/file-state'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { slugDirOf } from '../conversation/native-paths'
import { UnifiedLog } from '../conversation/unified-log'
import { warnLog } from '../logging'
import { withHistoryLock } from './history-lock'

const NATIVE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const PASTE_HASH = /^[0-9a-f]{8,128}$/

function claudeHome(): string {
  return path.join(os.homedir(), '.claude')
}

async function isPlainDirectory(dir: string): Promise<boolean> {
  try {
    const stat = await fsp.lstat(dir)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

/** Every file of one native conversation outside its session directory
 *  except the transcript `<id>.jsonl`. A link is removed as a link: nothing
 *  it points to is entered. */
export async function removeNativeTraces(settingsDir: string, nativeId: string): Promise<void> {
  await removeTracesIn(slugDirOf(settingsDir), nativeId)
}

/** The same by the folder of the transcript, when no session directory leads to it. */
export async function removeTracesIn(slugDir: string, nativeId: string): Promise<void> {
  if (!NATIVE_ID.test(nativeId)) return
  if (await isPlainDirectory(slugDir)) {
    const transcript = `${nativeId}.jsonl`
    UnifiedLog.invalidate(path.join(slugDir, transcript)) // closes its index
    for (const name of await fsp.readdir(slugDir)) {
      if (name !== nativeId && !name.startsWith(`${transcript}.`)) continue
      const file = path.join(slugDir, name)
      await fsp.rm(file, { recursive: await isPlainDirectory(file), force: true })
    }
  }
  const home = claudeHome()
  await fsp.rm(path.join(home, 'session-env', nativeId), { recursive: true, force: true })
  // The CLI names a conversation's agent team `session-<first 8 characters>`;
  // a prefix is not an identity, so only the team this conversation leads
  // goes, with its task list. The deletion runs only once the lead's CLI has
  // exited; in-process teammates ended with it. A teammate of another
  // backend is a process of its own that may still use the team.
  const team = `session-${nativeId.slice(0, 8)}`
  const teamDir = path.join(home, 'teams', team)
  if (!(await isPlainDirectory(teamDir))) return
  const config = await teamConfig(teamDir)
  if (config?.leadSessionId !== nativeId) return
  if (!config.members.every((member) => member.backendType === 'in-process')) {
    warnLog('Agent team of a deleted conversation kept: a teammate runs outside its CLI', { team })
    return
  }
  await fsp.rm(path.join(home, 'tasks', team), { recursive: true, force: true })
  await fsp.rm(teamDir, { recursive: true, force: true })
}

async function teamConfig(
  teamDir: string,
): Promise<{ leadSessionId: string; members: { backendType?: unknown }[] } | undefined> {
  try {
    const config = JSON.parse(await fsp.readFile(path.join(teamDir, 'config.json'), 'utf8')) as {
      leadSessionId?: unknown
      members?: unknown
    }
    if (typeof config.leadSessionId !== 'string') return undefined
    const members = Array.isArray(config.members) ? (config.members as { backendType?: unknown }[]) : []
    return { leadSessionId: config.leadSessionId, members }
  } catch {
    return undefined
  }
}

/** The Claude CLI's prompt history keeps every submitted prompt with its
 *  conversation id; the prompts of these conversations go, and the pasted
 *  texts only they referenced. The CLI appends to and rewrites this file only
 *  under its lock (history-lock.ts); Bridge takes the same one. */
export async function purgePromptHistory(nativeIds: Iterable<string>): Promise<void> {
  const ids = new Set([...nativeIds].filter((id) => NATIVE_ID.test(id)))
  if (ids.size === 0) return
  const home = claudeHome()
  const file = path.join(home, 'history.jsonl')
  if (!fs.existsSync(file)) return
  const dropped = await withHistoryLock(file, () =>
    rewriteJsonLines(file, [...ids], (entry) => {
      const id = (entry as { sessionId?: unknown }).sessionId
      return typeof id === 'string' && ids.has(id)
    }),
  )
  if (!dropped) return
  const hashes = new Set(dropped.removed.flatMap(pasteHashes))
  for (const hash of hashes) {
    if (dropped.kept.some((line) => line.includes(hash))) continue
    await fsp.rm(path.join(home, 'paste-cache', `${hash}.txt`), { force: true })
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

/** Rewrites a JSON-lines file without the entries `drop` matches, through a
 *  sibling that replaces it. Only lines containing one of `needles` are
 *  parsed. The caller excludes every other writer of the file (a lock, or no
 *  live writer); a file that still changed while it was read is left as it
 *  is and fails the deletion, which can be repeated. Null when nothing was
 *  dropped. */
export async function rewriteJsonLines(
  file: string,
  needles: readonly string[],
  drop: (entry: unknown) => boolean,
): Promise<{ removed: string[]; kept: string[] } | null> {
  const before = await fsp.stat(file).catch(absent)
  if (!before) return null
  const kept: string[] = []
  const removed: string[] = []
  for (const line of new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(await fsp.readFile(file))
    .split('\n')) {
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
  const temporary = `${file}.${String(process.pid)}.deleting`
  try {
    await fsp.writeFile(temporary, kept.join('\n'), { mode: before.mode & 0o777 })
    const after = await fsp.stat(file)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino)
      throw new Error(`${path.basename(file)} changed while it was rewritten`)
    await fsp.rename(temporary, file)
  } finally {
    await fsp.rm(temporary, { force: true })
  }
  return { removed, kept }
}
