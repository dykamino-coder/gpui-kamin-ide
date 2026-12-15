import { lstat, readdir, statfs } from 'node:fs/promises'
import path from 'node:path'
import { computeProjectSlug } from '../conversation/native-paths'
import { MANIFEST_FILE } from '../conversation/manifest'

type Owner = 'claude' | 'codex' | 'antigravity' | 'shared'
export interface ChatRoots {
  claude: string
  codex: string
  antigravity: string
}

function sessionOwner(names: string[]): Owner {
  if (names.includes(MANIFEST_FILE)) return 'shared'
  const owners: Owner[] = []
  if (names.includes('.mcp.json') || names.includes('CLAUDE.md')) owners.push('claude')
  if (names.includes('.bridge-codex-agents') || names.some((name) => name.startsWith('codex-choice-')))
    owners.push('codex')
  if (names.includes('.bridge-agy-settings.json') || names.includes('GEMINI.md')) owners.push('antigravity')
  return owners.length === 1 ? owners[0]! : 'shared'
}

// Count allocated blocks, including directory entries, indexes and session
// support files. Never open a transcript, follow links or count two hard links.
export async function measureChatDisk(roots: ChatRoots) {
  const bytes = { claude: 0, codex: 0, antigravity: 0, shared: 0 }
  const owners = new Map<string, Owner>()
  const linked = new Map<string, { owner: Owner; size: number }>()
  let partial = false
  let estimated = false
  const sessions = path.join(roots.claude, 'bridge-sessions')
  const projects = path.join(roots.claude, 'projects')
  function unavailable(error: unknown) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') partial = true
  }
  async function visit(file: string, owner: Owner, depth = 0): Promise<void> {
    try {
      const info = await lstat(file, { bigint: true })
      if (!info.isSymbolicLink() && !info.isDirectory() && !info.isFile()) return
      const allocated = typeof info.blocks === 'bigint' && process.platform !== 'win32'
      const size = allocated ? Number(info.blocks) * 512 : Number(info.size)
      if (!allocated) estimated = true
      if (!info.isDirectory() && info.nlink > 1n) {
        // Defer attribution until every tree has been visited. The order of
        // concurrent readers must not decide who owns a shared file.
        const key = info.dev + ':' + info.ino
        const entry = linked.get(key)
        if (!entry) linked.set(key, { owner, size })
        else if (entry.owner !== owner) entry.owner = 'shared'
        return
      }
      const names = info.isDirectory() ? await readdir(file) : undefined
      if (names && depth === 2 && file.startsWith(sessions + path.sep)) {
        owner = sessionOwner(names)
        owners.set(computeProjectSlug(file), owner)
      }
      bytes[owner] += size
      if (!names) return
      const next = async (name: string) =>
        visit(path.join(file, name), file === projects ? (owners.get(name) ?? 'shared') : owner, depth + 1)
      // Bound concurrency across the entire walk, including deeply nested sessions.
      if (depth === 0) {
        const entries = names.values()
        await Promise.all(
          Array.from({ length: 4 }, async () => {
            for (const name of entries) await next(name)
          }),
        )
      } else {
        for (const name of names) await next(name)
      }
    } catch (error) {
      unavailable(error)
    }
  }

  await visit(sessions, 'shared')
  await visit(projects, 'shared')
  for (const dir of ['file-history', 'tasks']) await visit(path.join(roots.claude, dir), 'claude')
  for (const dir of ['sessions', 'archived_sessions', 'generated_images'])
    await visit(path.join(roots.codex, dir), 'codex')
  for (const dir of ['conversations', 'brain']) await visit(path.join(roots.antigravity, dir), 'antigravity')
  for (const { owner, size } of linked.values()) bytes[owner] += size
  const volume = await statfs(roots.claude).then(
    (s) => ({
      availableBytes: s.bavail * s.bsize,
      totalBytes: s.blocks * s.bsize,
    }),
    () => null,
  )
  const { shared, ...byEngine } = bytes
  return {
    byEngine,
    sharedBytes: shared,
    totalBytes: Object.values(bytes).reduce((a, b) => a + b, 0),
    partial,
    estimated,
    volume,
    measuredAt: new Date().toISOString(),
  }
}

export function chatDiskSampler(scan: () => ReturnType<typeof measureChatDisk>, now = Date.now) {
  let cached: Awaited<ReturnType<typeof scan>> | null = null
  let refreshAt = 0
  let running = false
  return () => {
    if (!running && now() >= refreshAt) {
      running = true
      void scan()
        .then(
          (value) => {
            cached = value
            refreshAt = now() + 300_000
          },
          () => {
            refreshAt = now() + 30_000
          },
        )
        .finally(() => {
          running = false
        })
    }
    return cached
  }
}
