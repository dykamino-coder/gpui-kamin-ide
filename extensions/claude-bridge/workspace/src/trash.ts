import { randomUUID } from 'node:crypto'
import { lstat, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

/** Headless workspaces have no desktop shell. Keep a restorable entry in the
 * Linux user's trash. Never copy and erase when the move cannot be atomic. */
export async function trash(uri: { fsPath: string }, options?: { recursive?: boolean; useTrash?: boolean }) {
  const source = uri.fsPath
  if (!options?.useTrash) throw new Error('Permanent deletion is unavailable.')
  const stat = await lstat(source)
  if (!(options.recursive ? stat.isDirectory() : stat.isFile())) throw new Error('The item has changed.')
  const home = process.env.XDG_DATA_HOME || path.join(homedir(), '.local', 'share')
  const bin = path.join(home, 'Trash')
  const key = randomUUID()
  const info = path.join(bin, 'info', key + '.trashinfo')
  const file = path.join(bin, 'files', key)
  for (const dir of [bin, path.dirname(info), path.dirname(file)]) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    if (!(await lstat(dir)).isDirectory()) throw new Error('The trash folder is unavailable.')
  }
  const now = new Date()
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
  const original = source.split('/').map(encodeURIComponent).join('/')
  await writeFile(info, `[Trash Info]\nPath=${original}\nDeletionDate=${local}\n`, { flag: 'wx', mode: 0o600 })
  try {
    await rename(source, file)
  } catch (error) {
    await unlink(info)
    if ((error as NodeJS.ErrnoException).code === 'EXDEV') {
      throw new Error('Trash is on another drive. Your files are still in place.')
    }
    throw error
  }
}
