// Files and folders of another program: their fingerprint and their copy. A
// copy gets its name only when all of it is there.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { bridgeHome } from '../bridge-home'
import type { Context } from './found'
import { namesClaudeHome } from './moved-paths'

interface TreeFile { full: string; relative: string; size: number }

/** What a package manager or git makes again: a change in it is no change of a skill. */
const MADE = new Set(['.git', 'node_modules'])
/** Left free for everything else on the disk. */
const SPARE_BYTES = 200 * 1024 * 1024

/** Every file at or below a path. A link is what it leads to. */
async function filesOf(root: string, enter: (name: string) => boolean): Promise<TreeFile[]> {
  const files: TreeFile[] = []
  async function visit(full: string, relative: string, above: string[]): Promise<void> {
    const stat = await fs.promises.stat(full)
    if (stat.isFile()) { files.push({ full, relative, size: stat.size }); return }
    if (!stat.isDirectory()) return
    const real = await fs.promises.realpath(full)
    if (above.includes(real)) throw new Error(`A link leads back to its own folder: ${full}`)
    for (const name of (await fs.promises.readdir(full)).sort()) {
      if (enter(name)) await visit(path.join(full, name), relative ? `${relative}/${name}` : name, [...above, real])
    }
  }
  await visit(root, '', [])
  return files
}

/** `leadsBack`: a file of it names the folder of Claude Code. */
export async function readTree(root: string, mark: Context['mark']): Promise<{ print: string; leadsBack?: boolean }> {
  const lines: [string, string][] = []
  let leadsBack = false
  for (const { full, relative } of await filesOf(root, (name) => !MADE.has(name))) {
    const content = await fs.promises.readFile(full)
    lines.push([relative, mark(content)])
    leadsBack ||= namesClaudeHome(content)
  }
  return { print: mark(lines), ...(leadsBack ? { leadsBack } : {}) }
}

const megabytes = (bytes: number): string => `${Math.ceil(bytes / 1024 / 1024)} MB`

async function requireSpace(folder: string, bytes: number): Promise<void> {
  const { bavail, bsize } = await fs.promises.statfs(folder)
  const free = bavail * bsize
  if (free < bytes + SPARE_BYTES) throw new Error(`Not enough disk space: ${megabytes(bytes)} to copy, ${megabytes(free)} free`)
}

/** Beside a new copy: the one it replaces, and the place of both in Bridge's folder. */
const REPLACED = '.replaced'
const PLACE = '.place'
const incoming = () => path.join(bridgeHome().root, 'incoming')

/** Removes what an interrupted transfer left. Of a copy that it had taken away
 *  and not replaced yet there is no other: that one goes back to its place first. */
export async function clearIncoming(): Promise<void> {
  const folder = incoming()
  const names = fs.existsSync(folder) ? await fs.promises.readdir(folder) : []
  for (const name of names.filter((one) => one.endsWith(PLACE))) {
    const taken = path.join(folder, name.slice(0, -PLACE.length) + REPLACED)
    const to = path.join(bridgeHome().root, await fs.promises.readFile(path.join(folder, name), 'utf8'))
    if (!fs.existsSync(taken) || fs.existsSync(to)) continue
    await fs.promises.mkdir(path.dirname(to), { recursive: true })
    await fs.promises.rename(taken, to)
  }
  await fs.promises.rm(folder, { recursive: true, force: true })
}

/** Copies a file or a folder and puts it in the place of `to`. */
export async function copyTree(from: string, to: string): Promise<void> {
  const files = await filesOf(from, () => true)
  const part = path.join(incoming(), randomUUID())
  await fs.promises.mkdir(incoming(), { recursive: true })
  await requireSpace(incoming(), files.reduce((sum, { size }) => sum + size, 0))
  try {
    if ((await fs.promises.stat(from)).isDirectory()) await fs.promises.mkdir(part)
    for (const { full, relative } of files) {
      const target = path.join(part, relative)
      await fs.promises.mkdir(path.dirname(target), { recursive: true })
      await fs.promises.copyFile(full, target)
    }
    await fs.promises.mkdir(path.dirname(to), { recursive: true })
    const replaced = part + REPLACED
    const had = fs.existsSync(to)
    if (had) {
      await fs.promises.writeFile(part + PLACE, path.relative(bridgeHome().root, to))
      await fs.promises.rename(to, replaced)
    }
    try { await fs.promises.rename(part, to) } catch (error) {
      if (had) await fs.promises.rename(replaced, to)
      throw error
    }
    await fs.promises.rm(replaced, { recursive: true, force: true })
    await fs.promises.rm(part + PLACE, { force: true })
  } finally {
    await fs.promises.rm(part, { recursive: true, force: true })
  }
}
