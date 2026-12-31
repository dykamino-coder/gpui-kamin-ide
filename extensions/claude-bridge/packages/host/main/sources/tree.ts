// Files and folders of another program: their fingerprint and their copy. A
// copy gets its name only when all of it is there.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { bridgeHome } from '../bridge-home'
import type { Context, CopyReport } from './found'
import { moveFolder } from '../../move-folder'

/** link: where in the same tree it leads. */
interface TreeFile { full: string; relative: string; size: number; link?: { to: string; folder: boolean } }

/** What a package manager or git makes again: a change in it is no change of a skill. */
const MADE = new Set(['.git', 'node_modules'])
/** Left free for everything else on the disk. */
const SPARE_BYTES = 200 * 1024 * 1024
const windows = process.platform === 'win32'

/** Every file at or below a path. A link that leads out of it is what it leads to. */
async function filesOf(root: string, enter: (name: string) => boolean): Promise<TreeFile[]> {
  const files: TreeFile[] = []
  const top = await fs.promises.realpath(root)
  async function visit(full: string, relative: string, above: string[]): Promise<void> {
    const linked = relative !== '' && (await fs.promises.lstat(full)).isSymbolicLink()
    if (linked && !fs.existsSync(full)) return // It leads to nothing there too.
    const stat = await fs.promises.stat(full)
    if (linked) {
      const to = path.relative(top, await fs.promises.realpath(full))
      if (!path.isAbsolute(to) && to.split(path.sep)[0] !== '..') {
        files.push({ full, relative, size: 0, link: { to, folder: stat.isDirectory() } })
        return
      }
    }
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

/** `leadsBack`: a file of it names a folder of the source. */
export async function readTree(root: string, { mark, paths }: Pick<Context, 'mark' | 'paths'>): Promise<{ print: string; leadsBack?: boolean }> {
  const lines: [string, string][] = []
  let leadsBack = false
  for (const { full, relative, link } of await filesOf(root, (name) => !MADE.has(name))) {
    if (link) {
      lines.push([relative, `-> ${link.to.replaceAll('\\', '/')}`])
      continue
    }
    const content = await fs.promises.readFile(full)
    lines.push([relative, mark(content)])
    leadsBack ||= paths.namedIn(content)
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
export async function clearIncoming(warn: (note: string) => void): Promise<void> {
  const folder = incoming()
  const names = fs.existsSync(folder) ? await fs.promises.readdir(folder) : []
  for (const name of names.filter((one) => one.endsWith(PLACE))) {
    // Publication consumes the staged tree in one rename. Cleanup can leave
    // both sidecars behind, even after the user later deletes the new copy.
    const staged = path.join(folder, name.slice(0, -PLACE.length))
    if (!fs.existsSync(staged)) continue
    const taken = staged + REPLACED
    const to = path.join(bridgeHome().root, await fs.promises.readFile(path.join(folder, name), 'utf8'))
    if (!fs.existsSync(taken) || fs.existsSync(to)) continue
    await fs.promises.mkdir(path.dirname(to), { recursive: true })
    await moveFolder(taken, to)
  }
  // Restoring an interrupted swap above is mandatory. Removing leftovers is not.
  await fs.promises.rm(folder, { recursive: true, force: true }).catch(() =>
    warn('Some temporary files from an earlier import are still in use.'))
}

/** Thousands of small files: most of the time of each is spent waiting for the disk. */
const AT_ONCE = 16

/** The first failure stops the rest; it is thrown when nothing is being written any more. */
async function eachAtOnce<T>(all: readonly T[], work: (one: T) => Promise<void>): Promise<void> {
  let next = 0
  const ended = await Promise.allSettled(Array.from({ length: Math.min(AT_ONCE, all.length) }, async () => {
    while (next < all.length) {
      try { await work(all[next++]!) } catch (error) {
        next = all.length
        throw error
      }
    }
  }))
  const failed = ended.find(({ status }) => status === 'rejected')
  if (failed) throw (failed as PromiseRejectedResult).reason
}

interface CopyOptions {
  check?: (copy: string) => Promise<void>
  /** What is done to the copy before it gets its name. */
  change?: ((copy: string) => Promise<void>) | undefined
  report: CopyReport
  /** Commit the directory entry while we can still restore the previous tree. */
  publish?: () => Promise<void>
}

/** Copies a file or a folder and puts it in the place of `to`. */
export async function copyTree(from: string, to: string, { change, report, check, publish }: CopyOptions): Promise<void> {
  const files = await filesOf(from, () => true)
  const total = files.reduce((sum, { size }) => sum + size, 0)
  const part = path.join(incoming(), randomUUID())
  await fs.promises.mkdir(incoming(), { recursive: true })
  await requireSpace(incoming(), total)
  let recovering = false
  try {
    if ((await fs.promises.stat(from)).isDirectory()) await fs.promises.mkdir(part)
    for (const folder of new Set(files.map(({ relative }) => path.dirname(path.join(part, relative))))) await fs.promises.mkdir(folder, { recursive: true })
    let copied = 0
    await eachAtOnce(files, async ({ full, relative, size, link }) => {
      const target = path.join(part, relative)
      // Windows lets anyone link folders, by the whole path, and few people link files.
      if (link?.folder && windows) await fs.promises.symlink(path.join(to, link.to), target, 'junction')
      else if (link && !windows) await fs.promises.symlink(path.relative(path.dirname(path.join(to, relative)), path.join(to, link.to)), target)
      else await fs.promises.copyFile(full, target)
      report.step((copied += size) / (total || 1))
    })
    await check?.(part)
    await change?.(part)
    await fs.promises.mkdir(path.dirname(to), { recursive: true })
    const replaced = part + REPLACED
    const had = fs.existsSync(to)
    if (had) {
      await fs.promises.writeFile(part + PLACE, path.relative(bridgeHome().root, to))
      await moveFolder(to, replaced)
    }
    try {
      await moveFolder(part, to)
      if (publish) {
        try { await publish() } catch (error) {
          await moveFolder(to, part).catch(rollback => {
            report.kept.add('The new folder was copied, but its registration failed.')
            throw rollback
          })
          throw error
        }
      }
    } catch (error) {
      if (had && !fs.existsSync(to)) {
        try { await moveFolder(replaced, to) } catch (rollback) {
          recovering = true // Keep the staged tree as evidence that publication did not complete.
          report.kept.add('The previous copy is in the recovery folder. KBridge could not put it back.')
          throw rollback
        }
      }
      throw error
    }
    if (had) {
      const cleanup = await Promise.allSettled([
        fs.promises.rm(part + PLACE, { force: true }),
        fs.promises.rm(replaced, { recursive: true, force: true }),
      ])
      if (cleanup.some(step => step.status === 'rejected')) {
        report.warn('The previous copy could not be cleaned up. KBridge will try again on the next import.')
      }
    }
  } catch (error) {
    if (!recovering) await fs.promises.rm(part, { recursive: true, force: true }).catch(() => report.warn('Temporary files could not be removed.'))
    throw error
  }
}
