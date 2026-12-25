// What a token has published, for the synced-files view: counts, the tree and
// the text of one file.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { warnLog } from '../logging'
import { readRange } from '../pty/jsonl-lines'
import { countFiles } from './read-file-map'
import { getUserSyncDir, publishedFileRoot, publishedProjects } from './storage'

/** The viewer shows no more of one file. */
const VIEW_BYTES = 512 * 1024

export async function publishedStatus(owner: string) {
  const has = (root: string, ...file: string[]) => fs.existsSync(path.join(root, ...file))
  const count = (root: string, kind: string) => countFiles(path.join(root, kind))
  const common = async (root: string) => ({
    skills: await count(root, 'skills'),
    agents: await count(root, 'agents'),
    commands: await count(root, 'commands'),
    hasClaudeMd: has(root, 'CLAUDE.md'),
    hasAgentsMd: has(root, 'AGENTS.md'),
  })
  const userDir = getUserSyncDir(owner)
  const user = fs.existsSync(userDir)
    ? { ...(await common(userDir)), hasSettings: has(userDir, 'settings.json') }
    : null
  const projects = []
  for (const { directory, projectPath } of publishedProjects(owner))
    projects.push({
      projectPath,
      ...(await common(directory)),
      rules: await count(directory, 'rules'),
      hasDotClaudeMd: has(directory, '.claude', 'CLAUDE.md'),
      hasDotAgentsMd: has(directory, '.claude', 'AGENTS.md'),
      hasClaudeJson: has(directory, '.claude.json'),
    })
  return { user, projects }
}

interface Node {
  name: string
  type: 'dir' | 'file'
  size?: number
  children?: Node[]
}

/** Off the main thread's back: a published tree holds thousands of files. */
async function tree(dir: string): Promise<Node[]> {
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true })
    const nodes: Node[] = []
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) nodes.push({ name: entry.name, type: 'dir', children: await tree(full) })
      else if (entry.isFile()) {
        // Without a size: deleted since the listing.
        const size = await fsp.stat(full).then(
          (stat) => stat.size,
          () => 0,
        )
        nodes.push({ name: entry.name, type: 'file', size })
      }
    }
    return nodes
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      warnLog('Listing synced files failed', { dir, err: String(error) })
    return []
  }
}

export async function publishedTree(owner: string) {
  const userDir = getUserSyncDir(owner)
  const projects = []
  for (const { directory, projectPath } of publishedProjects(owner))
    projects.push({ projectPath, path: directory, tree: await tree(directory) })
  return { user: { path: userDir, exists: fs.existsSync(userDir), tree: await tree(userDir) }, projects }
}

/** The start of one published file; null for a path outside the files of `owner`. */
export async function publishedFile(owner: string, file: string) {
  const root = publishedFileRoot(owner, file)
  if (!root) return null
  const real = await fsp.realpath(file)
  const relative = path.relative(await fsp.realpath(root), real)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null
  const stat = await fsp.stat(real)
  if (stat.isDirectory()) return 'directory' as const
  const content = (await readRange(real, 0, Math.min(stat.size, VIEW_BYTES))).toString('utf-8')
  return { path: file, size: stat.size, truncated: stat.size > VIEW_BYTES, content }
}
