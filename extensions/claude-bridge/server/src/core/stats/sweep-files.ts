// Which transcripts there are to read: every chat, and the subagents it ran.
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { projectsDir, transcriptIdOf } from '../conversation/native-paths'
import { debugLog } from '../logging'
import type { JsonlFileInfo } from './sweep-cache'

const PROJECTS_DIR = projectsDir()

async function entriesOf(dir: string, what: string): Promise<fs.Dirent[]> {
  try {
    return await fsp.readdir(dir, { withFileTypes: true })
  } catch (error) {
    debugLog(`jsonl-sweeper ${what} unavailable`, { error: String(error) })
    return []
  }
}

/** Paths only, never what the files hold. */
export async function listTranscripts(): Promise<JsonlFileInfo[]> {
  const files: JsonlFileInfo[] = []
  if (!fs.existsSync(PROJECTS_DIR)) return files
  for (const slug of await fsp.readdir(PROJECTS_DIR, { withFileTypes: true })) {
    if (!slug.isDirectory()) continue
    const slugDir = path.join(PROJECTS_DIR, slug.name)
    for (const entry of await entriesOf(slugDir, 'directory')) {
      if (entry.isFile()) {
        if (transcriptIdOf(entry.name))
          files.push({ path: path.join(slugDir, entry.name), isSubagent: false, parentSessionId: null })
        continue
      }
      if (!entry.isDirectory()) continue
      // The CLI writes each subagent to its own file under
      // <slug>/<chat>/subagents. Its tokens count, but it is no chat of its own.
      const subagents = path.join(slugDir, entry.name, 'subagents')
      for (const { name } of await entriesOf(subagents, 'subagent directory'))
        if (name.endsWith('.jsonl'))
          files.push({ path: path.join(subagents, name), isSubagent: true, parentSessionId: entry.name })
    }
  }
  return files
}

/** One at a time: a large history must not start thousands of reads at once. */
export async function withModifiedTimes(
  files: readonly JsonlFileInfo[],
): Promise<Array<{ info: JsonlFileInfo; mtimeMs: number }>> {
  const stated: Array<{ info: JsonlFileInfo; mtimeMs: number }> = []
  for (const info of files) {
    try {
      stated.push({ info, mtimeMs: (await fsp.stat(info.path)).mtimeMs })
    } catch (error) {
      debugLog('jsonl-sweeper queued file unavailable', { error: String(error) })
    }
  }
  return stated
}
