import type { Stats } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { openTranscript, readWindow } from './line-reader'
import { isPlainFile } from './plain-files'
import { parseEntry, timestampOf } from './render'
import { listTranscripts, resolveScope, subagentDirs, type CallerContext } from './scope'

interface SearchTarget {
  key: string
  conversationId: string
  agentId: string | null
  file: string
  started: string
  messageRoots?: readonly string[]
}

const starts = new Map<string, { identity: string; size: number; mtime: number; ctime: number; value: string }>()
async function startedAt(file: string, st: Stats): Promise<string> {
  try {
    const identity = `${st.dev}:${st.ino}:${st.birthtimeMs}`
    const cached = starts.get(file)
    // An undated header may gain its first timestamp on the next append.
    if (
      cached?.identity === identity &&
      (st.size > cached.size
        ? cached.value !== ''
        : st.size === cached.size && st.mtimeMs === cached.mtime && st.ctimeMs === cached.ctime)
    ) {
      cached.size = st.size
      cached.mtime = st.mtimeMs
      cached.ctime = st.ctimeMs
      return cached.value
    }
    const fh = await openTranscript(file)
    try {
      const b = await readWindow(fh, Buffer.allocUnsafe(Math.min(st.size, 16 * 1024)), 0)
      let value = ''
      for (const line of b.toString('utf8').split('\n')) {
        const t = timestampOf(parseEntry(line) ?? {})
        if (t) {
          value = t
          break
        }
      }
      starts.delete(file)
      starts.set(file, { identity, size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, value })
      if (starts.size > 512) starts.delete(starts.keys().next().value!)
      return value
    } finally {
      await fh.close()
    }
  } catch {
    /* unreadable — sorts last */
  }
  return ''
}

export async function searchTargets(
  ctx: CallerContext,
  ids: Set<string> | null,
  withSubagents: boolean,
): Promise<SearchTarget[]> {
  if (ids?.size === 0) return []
  const scope = resolveScope(ctx)
  const want = ids ? new Set([...ids].map((id) => scope.aliases.get(id) ?? id)) : null
  const refs = listTranscripts(ctx, scope, true, want)
  const out: SearchTarget[] = []
  const withStart = []
  for (let i = 0; i < refs.length; i += 8) {
    ctx.signal?.throwIfAborted()
    withStart.push(
      ...(await Promise.all(
        refs.slice(i, i + 8).map(async (ref) => ({ ref, started: await startedAt(ref.file, ref.stat) })),
      )),
    )
  }
  withStart.sort((a, b) =>
    a.started === b.started ? a.ref.conversationId.localeCompare(b.ref.conversationId) : a.started < b.started ? 1 : -1,
  )
  for (const { ref, started } of withStart) {
    ctx.signal?.throwIfAborted()
    out.push({
      key: ref.conversationId,
      conversationId: ref.conversationId,
      agentId: null,
      file: ref.file,
      started,
      messageRoots: ref.messageRoots,
    })
    for (const dir of withSubagents ? subagentDirs(ref) : [])
      for (const name of (await fsp.readdir(dir)).sort()) {
        const m = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/.exec(name)
        const file = path.join(dir, name)
        if (m && isPlainFile(file)) {
          out.push({
            key: `${ref.conversationId}/${m[1]}`,
            conversationId: ref.conversationId,
            agentId: m[1]!,
            file,
            started,
          })
        }
      }
  }
  return out
}
