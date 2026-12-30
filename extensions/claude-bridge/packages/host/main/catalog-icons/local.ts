// Icon paths are relative to an enumerated directory, never supplied by the page.
import path from 'node:path'
import { constants } from 'node:fs'
import { lstat, open, realpath, readdir } from 'node:fs/promises'
import { iconLimit, imageUrl } from './image'

export type LocalIcon = { base: string; root: string } & (
  | { folder: string }
  | { files: string[]; revision: string }
)

function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

/** Refuse links, devices and files that grew while we were reading them. */
export async function readImage(file: string, root: string, limit = iconLimit, take = limit): Promise<Buffer | null> {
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
    const before = await lstat(actual)
    if (!before.isFile() || before.nlink !== 1) return null
    const handle = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
    try {
      const info = await handle.stat()
      if (info.dev !== before.dev || info.ino !== before.ino || await realpath(file) !== actual) return null
      if (!info.isFile() || info.size <= 0 || info.size > limit || info.nlink !== 1) return null
      const bytes = Buffer.alloc(Math.min(info.size, take))
      const read = await handle.read(bytes, 0, bytes.length, 0)
      return read.bytesRead === bytes.length ? bytes : null
    } finally {
      await handle.close()
    }
  } catch { return null }
}

const usual = ['icon.png', 'icon.svg', 'assets/icon.png', 'assets/icon.svg', 'assets/logo.png', 'assets/logo.svg']

//! У каталога нет права назначать корень доверия, даже через ссылку в середине пути.
export async function trustedFolder(base: string, dir: string): Promise<boolean> {
  if (!path.isAbsolute(base) || !path.isAbsolute(dir) || !inside(base, dir)) return false
  try {
    if ((await lstat(base)).isSymbolicLink()) return false
    let here = base
    for (const part of path.relative(base, dir).split(path.sep).filter(Boolean)) {
      here = path.join(here, part)
      if ((await lstat(here)).isSymbolicLink()) return false
    }
    return path.relative(await realpath(base), base) === '' && (base === dir || path.relative(await realpath(dir), dir) === '')
  } catch { return false }
}

export function mayHaveIcon(entries: { name: string }[]) {
  return entries.some(e => /^(assets|icon\.(png|svg))$/i.test(e.name))
}

// Discovery already saw an icon or assets directory. Only visible skills
// pay for checking the chain of directories and opening a candidate.
export function skillSource(base: string, root: string, file: string): LocalIcon | undefined {
  const folder = path.dirname(file)
  if (!inside(base, root) || !inside(root, folder)) return
  return { base, root, folder }
}

export async function localSource(base: string, root: string, declared: string): Promise<LocalIcon | null | undefined> {
  const folder = root
  if (!await trustedFolder(base, folder)) return null
  const names = [declared, '.claude-plugin/icon.png', '.claude-plugin/icon.svg', ...usual]
  const entries = new Set((await readdir(folder).catch(() => [] as string[])).map(name => name.toLowerCase()))
  const files: string[] = []
  const revisions: string[] = []
  const dirs = new Set([folder])
  for (const name of new Set(names)) {
    if (!name || name.length > 512 || /[:\0]|^[/\\]|(?:^|[/\\])\.\.(?:[/\\]|$)/.test(name)) continue
    const file = path.resolve(folder, name)
    if (!entries.has(path.relative(folder, file).split(path.sep)[0]!.toLowerCase())) continue
    const parent = path.dirname(file)
    if (!dirs.has(parent) && !await trustedFolder(folder, parent)) continue
    dirs.add(parent)
    const stat = await lstat(file).catch(() => null)
    if (!stat?.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.size > iconLimit) continue
    files.push(file)
    revisions.push([stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join('/'))
  }
  if (files.length) return { base, root, files, revision: revisions.join(',') }
}

export async function localImage(source: LocalIcon): Promise<string | null> {
  if (!await trustedFolder(source.base, source.root)) return null
  let left = iconLimit
  const files = 'folder' in source ? usual.map(name => path.join(source.folder, name)) : source.files
  for (const file of files) {
    const bytes = await readImage(file, source.root, left)
    if (!bytes) continue
    left -= bytes.length
    const url = imageUrl(bytes)
    if (url) return url
  }
  return null
}
