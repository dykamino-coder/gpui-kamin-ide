// The connectors of a chat's folder, found where Claude Code finds them. First
// the person's own for this project (`claude mcp add`, kept under `projects` in
// ~/.claude.json), then every .mcp.json from the folder up to the disk root, the
// nearest first. The same name found again is not used.
//
// A .mcp.json comes with the repository, so nothing in it starts until the
// person agrees: in Bridge (project-consent.ts), in their own Claude Code
// settings, or in the project's local settings once they trust the folder. A
// repository can carry the local settings too, hence the trust.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { configsFromClaudeJson, parseMcpJson } from './discovery'

type Json = Record<string, unknown>

/** The connectors of each folder, in the order in which a name is taken. */
export type ProjectScopes = Map<string, ExternalMcpServerConfig[]>

const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)

async function readObject(file: string): Promise<Json | undefined> {
  try {
    const parsed: unknown = JSON.parse(await fs.promises.readFile(file, 'utf-8'))
    return isObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** The folder and every folder above it, the nearest first. */
function upwards(folder: string): string[] {
  const all = [path.resolve(folder)]
  for (;;) {
    const up = path.dirname(all[all.length - 1]!)
    if (up === all[all.length - 1]) return all
    all.push(up)
  }
}

const sameFolder = (folder: string): string => {
  const full = path.resolve(folder)
  return process.platform === 'win32' ? full.toLowerCase() : full
}

/** How many of `folders` lie in the repository, and the main checkout when it is a worktree. */
async function repository(folders: string[]): Promise<{ inside: string[]; main?: string }> {
  for (const [at, folder] of folders.entries()) {
    const git = path.join(folder, '.git')
    const found = await fs.promises.stat(git).catch(() => null)
    if (!found) continue
    const link = found.isFile() ? await fs.promises.readFile(git, 'utf-8').catch(() => '') : ''
    const main = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(link)?.[1]
    return { inside: folders.slice(0, at + 1), ...(main ? { main: path.resolve(folder, main) } : {}) }
  }
  return { inside: folders.slice(0, 1) }
}

const names = (settings: Json | undefined, field: string): string[] => {
  const list = settings?.[field]
  return Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string') : []
}

async function projectScope(folder: string, home: Json | undefined, user: Json | undefined): Promise<ExternalMcpServerConfig[]> {
  const folders = upwards(folder)
  const { inside, main } = await repository(folders)
  const projectFolder = inside[inside.length - 1]!
  const projects = new Map(Object.entries(isObject(home?.projects) ? home.projects : {}).map(([key, value]) => [sameFolder(key), value]))
  const entryOf = (at: string): Json | undefined => {
    const entry = projects.get(sameFolder(at))
    return isObject(entry) ? entry : undefined
  }
  const project = entryOf(projectFolder) ?? (main ? entryOf(main) : undefined)
  const trusted = [...folders, ...(main ? [main] : [])].some(at => entryOf(at)?.hasTrustDialogAccepted === true)
  const local = await Promise.all(inside.map(at => readObject(path.join(at, '.claude', 'settings.local.json'))))
  const agreed = [user, project, ...(trusted ? local : [])]
  const allowed = new Set(agreed.flatMap(settings => names(settings, 'enabledMcpjsonServers')))
  const everything = agreed.some(settings => settings?.enableAllProjectMcpServers === true)
  const refused = new Set([user, project, ...local].flatMap(settings => names(settings, 'disabledMcpjsonServers')))

  const found = new Map<string, ExternalMcpServerConfig>()
  const own = isObject(project?.mcpServers) ? configsFromClaudeJson(project.mcpServers, path.join(os.homedir(), '.claude.json')) : []
  for (const config of own) {
    found.set(config.name, { ...config, sourceType: 'project', projectRoot: projectFolder, description: `Yours, for ${path.basename(projectFolder)}` })
  }
  const files = await Promise.all(folders.map(async at => ({ at, file: path.join(at, '.mcp.json'), parsed: await readObject(path.join(at, '.mcp.json')) })))
  for (const { at, file, parsed } of files) {
    if (!parsed) continue
    const entries = isObject(parsed.mcpServers) ? parsed.mcpServers : parsed
    for (const config of parseMcpJson(parsed, file)) {
      if (found.has(config.name) || refused.has(config.name)) continue
      // As written, so that a changed command is asked about again and a new
      // value of a variable in it is not.
      const key = createHash('sha256').update(JSON.stringify([sameFolder(at), config.name, entries[config.name]])).digest('hex')
      found.set(config.name, {
        ...config, sourceType: 'project', projectRoot: at, description: `From ${path.basename(at) || at}/.mcp.json`,
        consent: { key, given: everything || allowed.has(config.name) },
      })
    }
  }
  return [...found.values()]
}

export async function discoverProjectScopes(folders: Iterable<string>): Promise<ProjectScopes> {
  const absolute = [...folders].filter(folder => path.isAbsolute(folder))
  if (!absolute.length) return new Map()
  const [home, user] = await Promise.all([
    readObject(path.join(os.homedir(), '.claude.json')),
    readObject(path.join(os.homedir(), '.claude', 'settings.json')),
  ])
  return new Map(await Promise.all(absolute.map(async folder => [folder, await projectScope(folder, home, user)] as const)))
}