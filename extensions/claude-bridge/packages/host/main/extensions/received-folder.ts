// A folder that came to this host: what it is, and where its own files begin.
import fs from 'node:fs'
import path from 'node:path'
import {
  COMPONENT_MAX_BYTES, COMPONENT_MAX_ENTRIES, COMPONENT_MAX_FILE_BYTES, EXTENSION_MAX_BYTES, EXTENSION_MAX_FILES, isPublishableResource,
} from '@kamin/bridge-contracts/component-limits'
import type { FolderRequest } from '@kamin/bridge-contracts/folder-transfer'
import { folderReceiver } from '../../folder-receiver'
import { bridgeHome } from '../bridge-home'
import { isSkillFile } from '../components/folders'
import { frontmatterFields } from '../frontmatter'
import { hasPluginManifest, marketplaceFiles } from '../plugins/manifest-file'
import { skipComponentDirectory } from '../sync/component-resources'
import { ENTRYPOINT_MAX_BYTES } from './own-components'

const STALE_MS = 24 * 60 * 60_000

/** Beside the person's own files, so that a skill is put in its place in one step. */
export class ReceivedFolders {
  private readonly base = path.join(bridgeHome().root, '.received')
  /** Lent out: the person can take longer than a day to answer about one. */
  private readonly lent = new Set<string>()
  private readonly receive = folderReceiver('', {
    base: this.base, limits: { maxFiles: EXTENSION_MAX_FILES, maxBytes: EXTENSION_MAX_BYTES }, scripts: true,
  })

  async request(request: FolderRequest): Promise<string> {
    // Only an install ends an upload.
    if (request?.op === 'finish') throw new Error('Install the folder by its id.')
    if (request?.op === 'begin') await this.dropStale()
    return this.receive(request)
  }

  /** Gives the folder to `use`, then removes what is left of it. */
  async take<T>(id: string, use: (folder: string) => Promise<T>): Promise<T> {
    const folder = await this.receive({ op: 'finish', id })
    try {
      return await use(folder)
    } finally {
      await fs.promises.rm(path.dirname(folder), { recursive: true, force: true })
    }
  }

  /** An empty folder for what this host downloads itself. It goes when `use` ends. */
  async lend<T>(use: (folder: string) => Promise<T>): Promise<T> {
    await this.dropStale()
    await fs.promises.mkdir(this.base, { recursive: true, mode: 0o700 })
    const folder = await fs.promises.mkdtemp(path.join(this.base, '.download-'))
    this.lent.add(path.basename(folder))
    try {
      return await use(folder)
    } finally {
      this.lent.delete(path.basename(folder))
      await fs.promises.rm(folder, { recursive: true, force: true })
    }
  }

  /** What a host that stopped in the middle left. */
  private async dropStale(): Promise<void> {
    for (const name of await fs.promises.readdir(this.base).catch(() => [])) {
      if (this.lent.has(name)) continue
      const place = path.join(this.base, name)
      const stat = await fs.promises.lstat(place).catch(() => null)
      if (stat && Date.now() - stat.mtimeMs > STALE_MS) await fs.promises.rm(place, { recursive: true, force: true })
    }
  }
}

export type Recognized = { kind: 'plugin'; root: string } | { kind: 'skill'; root: string; name: string }

/** Files of the system that say nothing of what the folder is. */
const NOISE = new Set(['.DS_Store', '__MACOSX', 'Thumbs.db', 'desktop.ini'])
const PLUGIN_PARTS = ['skills', 'agents', 'commands', 'hooks', '.mcp.json', '.lsp.json']

export async function recognize(folder: string): Promise<Recognized> {
  let root = folder
  for (;;) {
    const entries = (await fs.promises.readdir(root, { withFileTypes: true })).filter(({ name }) => !NOISE.has(name))
    const skill = entries.find((entry) => entry.isFile() && isSkillFile(entry.name))
    if (hasPluginManifest(root)) return { kind: 'plugin', root }
    if (skill) return { kind: 'skill', root, name: await skillName(path.join(root, skill.name), path.basename(root)) }
    if (marketplaceFiles(root).length) throw new Error('This folder is a marketplace. Add it as one, then install its plugins by name.')
    if (entries.some(({ name }) => PLUGIN_PARTS.includes(name))) return { kind: 'plugin', root }
    // An archive often holds one folder with everything in it.
    if (entries.length !== 1 || !entries[0]!.isDirectory()) throw new Error('There is no plugin and no SKILL.md in this folder.')
    root = path.join(root, entries[0]!.name)
  }
}

/** An archive's folder is often named by the repository and its branch, so the skill's own name goes first. */
async function skillName(file: string, folder: string): Promise<string> {
  return frontmatterFields(await fs.promises.readFile(file, 'utf8')).text('name') ?? folder
}

/** Over these limits the upload leaves out the text or everything beside it, so the engines
 *  would get a skill that is not whole. Pictures and other binary files are never sent. */
export async function refuseOversized(skill: string): Promise<void> {
  let entries = 0
  let bytes = 0
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory() && skipComponentDirectory(entry.name)) continue
      if (!isPublishableResource(path.relative(skill, file).split(path.sep).join('/'))) continue
      if (++entries > COMPONENT_MAX_ENTRIES) throw new Error(`A skill can have ${COMPONENT_MAX_ENTRIES} files at most.`)
      if (entry.isDirectory()) { await walk(file); continue }
      const { size } = await fs.promises.stat(file)
      const own = dir === skill && isSkillFile(entry.name)
      if (own && size > ENTRYPOINT_MAX_BYTES) throw new Error(`The ${entry.name} of a skill can have ${ENTRYPOINT_MAX_BYTES / 1000} KB at most.`)
      if (own || size > COMPONENT_MAX_FILE_BYTES) continue
      if (!(await fs.promises.readFile(file)).includes(0)) bytes += size
      if (bytes > COMPONENT_MAX_BYTES) throw new Error(`A skill can have ${COMPONENT_MAX_BYTES / 1024 / 1024} MB of text at most.`)
    }
  }
  await walk(skill)
}
