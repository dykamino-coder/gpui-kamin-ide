// What agy keeps of a conversation in its home besides the database and
// brain/<id> that its `conversations clean` and the driver remove
// (antigravity-launch.ts forgetNative): the title annotation, the presence
// lock, the summary cache entry (title and a preview of the first prompt),
// the last-conversation pointer of its workspace and the prompts of that
// workspace in agy's prompt history. The workspace is the Bridge session
// directory, which the deletion removes with everything in it.

import fs from 'node:fs'
import path from 'node:path'
import { rewriteJsonLines } from './conversation-traces'

export function forgetAntigravityTraces(appDir: string, workspace: string, id: string): void {
  fs.rmSync(path.join(appDir, 'annotations', `${id}.pbtxt`), { force: true })
  fs.rmSync(path.join(appDir, 'presence', `${id}.lock`), { force: true })
  rewriteJsonFile(path.join(appDir, 'cache', 'conversation_metadata.json'), (data) => {
    const conversations = (data as { conversations?: Record<string, unknown> }).conversations
    if (!conversations || typeof conversations !== 'object' || !(id in conversations)) return false
    delete conversations[id]
    return true
  })
  rewriteJsonFile(path.join(appDir, 'cache', 'last_conversations.json'), (data) => {
    const map = data as Record<string, unknown>
    const stale = Object.keys(map).filter((key) => map[key] === id || key === workspace)
    for (const key of stale) delete map[key]
    return stale.length > 0
  })
  rewriteJsonLines(path.join(appDir, 'history.jsonl'), [JSON.stringify(workspace).slice(1, -1)], (entry) => {
    return (entry as { workspace?: unknown }).workspace === workspace
  })
}

/** A cache agy rewrites as a whole: an unreadable one is left to agy. */
function rewriteJsonFile(file: string, change: (data: unknown) => boolean): void {
  let data: unknown
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return
  }
  if (!data || typeof data !== 'object' || !change(data)) return
  const temporary = `${file}.${String(process.pid)}.deleting`
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { mode: 0o600 })
  try {
    fs.renameSync(temporary, file)
  } catch (error) {
    fs.rmSync(temporary, { force: true })
    throw error
  }
}
