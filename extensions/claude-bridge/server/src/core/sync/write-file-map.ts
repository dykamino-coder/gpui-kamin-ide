import fsp from 'node:fs/promises'
import path from 'node:path'

/** Write a Record<relativePath, content> into a directory. Async so the sync
 *  upload handler (fires on every client poll) doesn't block the event loop on
 *  a recursive mkdir+write over the whole skills/agents/commands tree. */
export async function writeFileMap(baseDir: string, files: Record<string, string>): Promise<void> {
  // A sync payload is a complete snapshot, not an additive patch. Removing the
  // old tree first is what makes disable/uninstall/delete visible instead of
  // leaving stale components discoverable forever.
  await fsp.rm(baseDir, { recursive: true, force: true })
  const root = path.resolve(baseDir)
  const batch = new Map<string, { file: string; content: string }>()
  async function flush() {
    // Cleanup may delete the staging tree as soon as an error escapes.
    // Drain every in-flight operation first, including sibling failures.
    const results = await Promise.allSettled(
      [...batch.values()].map(async ({ file, content }) => {
        await fsp.mkdir(path.dirname(file), { recursive: true })
        await fsp.writeFile(file, content, 'utf-8')
      }),
    )
    batch.clear()
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
  for (const [relPath, content] of Object.entries(files)) {
    if (typeof content !== 'string' || !relPath || relPath.includes('\\')) continue
    const fullPath = path.resolve(root, relPath)
    const relative = path.relative(root, fullPath)
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue
    // Serialize aliases even on case-insensitive volumes.
    const key = relative.normalize('NFC').toLowerCase()
    if (batch.has(key) || batch.size === 8) await flush()
    batch.set(key, { file: fullPath, content })
  }
  if (batch.size) await flush()
}
