// Icon paths are relative to an enumerated directory, never supplied by the page.
import path from 'node:path'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { iconLimit, imageUrl } from './image'

export interface LocalIcon {
  root: string
  folder: string
  declared?: string
}

function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

/** Refuse links, devices and files that grew while we were reading them. */
export async function readImage(file: string, root: string): Promise<Buffer | null> {
  try {
    if (!inside(root, file)) return null
    let at = root
    for (const part of path.relative(root, file).split(path.sep)) {
      at = path.join(at, part)
      const info = await lstat(at)
      if (info.isSymbolicLink() || (at === file && !info.isFile())) return null
    }
    const actual = await realpath(file)
    if (!inside(root, actual)) return null
    const handle = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size <= 0 || info.size > iconLimit || info.nlink !== 1) return null
      const bytes = Buffer.alloc(info.size)
      const read = await handle.read(bytes, 0, bytes.length, 0)
      return read.bytesRead === info.size ? bytes : null
    } finally {
      await handle.close()
    }
  } catch { return null }
}

const usual = ['icon.png', 'icon.svg', 'assets/icon.png', 'assets/icon.svg', 'assets/logo.png', 'assets/logo.svg']

export async function localImage(source: LocalIcon): Promise<string | null> {
  const { root, folder, declared } = source
  if (!path.isAbsolute(root) || !inside(root, folder) || (await lstat(root)).isSymbolicLink()) return null
  const base = await realpath(root)
  const dir = path.join(base, path.relative(root, folder))
  const names = declared === undefined ? usual : [declared, '.claude-plugin/icon.png', '.claude-plugin/icon.svg', ...usual]
  for (const name of names) {
    if (!name || name.length > 512 || /[:\0]|^[/\\]|(?:^|[/\\])\.\.(?:[/\\]|$)/.test(name)) continue
    const bytes = await readImage(path.resolve(dir, name), base)
    const url = bytes && imageUrl(bytes)
    if (url) return url
  }
  return null
}
