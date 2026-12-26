// ============================================================================
// Sync Client — uploads user-level and project-level files to bridge server
// ============================================================================

import fs from 'fs'
import path from 'path'
import { bridgeHome, projectClaudeDir } from '../bridge-home'
import { switchedOff } from '../components/switched-off'
import { sharesUserPlugins } from '../plugins/enabled'
import { userSettingsText } from '../hooks/user-hooks'
import { publishSync, syncTarget, type SyncResult } from './sync-publication'
import type { SyncUserData, SyncProjectData } from '@kamin/bridge-contracts/sync-types'
import { scopedToolHookPlugins } from './plugin-hooks'
import { buildPluginSnapshots } from './plugin-snapshot'
import { publishedProjectHooks, withoutHooks } from './project-hooks'
import { orderedFiles, walkComponentTree } from './component-walk'
import { attachSkillResources, componentText } from './component-resources'
import { createResourceBudget, type ResourceBudget } from '@kamin/bridge-contracts/component-limits'

export { resetSyncTimers, type SyncResult } from './sync-publication'

/**
 * Append a "lives on the client" note at the end of a synced entrypoint file.
 * The server-side Claude CLI sees this hint and (via Read tool) can ask the
 * client for sibling files at the original absolute path — which the client
 * reads from its own filesystem. Bounded text resources are also published;
 * binary or oversized assets remain on the client.
 */
function annotateWithClientPath(content: string, absClientPath: string): string {
  const marker = '<!-- bridge-sync -->'
  if (content.includes(marker)) return content // already annotated
  const footer = [
    '',
    '',
    '---',
    marker,
    `**Bridge sync note:** This file was synced from the user's machine. The original path is:`,
    '',
    '```',
    absClientPath,
    '```',
    '',
    `Any sibling files (scripts, references, assets) referenced from here live next to that file. If Bridge listed this component's resources, read a listed file through its returned resource path; any other sibling (binary or large files) stays on the client: call the Read tool with the absolute client-side path — e.g. \`${path.dirname(absClientPath)}/<filename>\`. Do NOT try to resolve relative paths against the session working directory; they will not exist on the server.`,
    '',
  ].join('\n')
  return content + footer
}

/** Publish entrypoints and bounded, non-executable text resources with client provenance. */
export async function readEntrypointMd(
  baseDir: string,
  kind: 'skills' | 'agents' | 'commands',
  componentSources: Record<string, string> = {},
  prefix = kind + '/',
  budget: ResourceBudget = createResourceBudget(),
  off: ReadonlySet<string> = new Set(),
): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  await walkComponentTree(baseDir, kind === 'commands', async (entry, full) => {
    const place = path.relative(baseDir, full).split(path.sep).join('/').replace(/\.md$/i, '')
    if (off.has(`${kind.slice(0, -1)}/${place}`)) return
    // Skill installers and dotfile managers link a component into place, as
    // the native CLI allows. A linked folder of commands is not entered: its
    // links could lead back here.
    const linked = entry.isSymbolicLink() ? await fs.promises.stat(full).catch(() => null) : null
    if (entry.isDirectory() || (kind !== 'commands' && linked?.isDirectory())) {
      // Prefer canonical names while accepting lowercase entrypoints.
      const candidates =
        kind === 'skills'
          ? ['SKILL.md', 'skill.md']
          : ['AGENT.md', 'agent.md', `${entry.name}.md`]
      for (const cand of candidates) {
        const mdPath = path.join(full, cand)
        try {
          const stat = await fs.promises.stat(mdPath)
          if (!stat.isFile() || stat.size > 100_000) break
          const raw = await componentText(mdPath, stat)
          if (raw === undefined) break
          result[`${entry.name}/${cand}`] = annotateWithClientPath(raw, mdPath)
          componentSources[`${prefix}${entry.name}/${cand}`] = mdPath
          break
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
      return
    }
    if ((entry.isFile() || linked?.isFile()) && entry.name.toLowerCase().endsWith('.md')) {
      try {
        const file = linked ? await fs.promises.realpath(full) : full
        const stat = linked ?? (await fs.promises.stat(file))
        if (stat.size > 100_000) return
        const raw = await componentText(file, stat)
        if (raw === undefined) return
        const relative = path.relative(baseDir, full).split(path.sep).join('/')
        result[relative] = annotateWithClientPath(raw, full)
        componentSources[prefix + relative] = full
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  })
  const files = orderedFiles(result)
  if (kind === 'skills') await attachSkillResources(files, componentSources, budget, prefix)
  return files
}

/** Safely read a text file, return undefined if missing/error */
async function safeReadFile(filePath: string): Promise<string | undefined> {
  try {
    return await fs.promises.readFile(filePath, 'utf-8')
  } catch {
    return undefined
  }
}

/** What the server applies from a person's own project settings. The file also
 *  holds private `env` values and permission answers: they stay on this machine. */
async function localSettings(file: string): Promise<string | undefined> {
  const text = (await safeReadFile(file))?.replace(/^\uFEFF/, '')
  if (!text?.trim()) return undefined
  try {
    const { disableAllHooks, statusLine } = JSON.parse(text)
    return JSON.stringify({ disableAllHooks, statusLine })
  } catch {
    return undefined
  }
}

/** What the person tells every agent. They may have both files, each brought
 *  from another program, so neither hides the other as in a project. */
async function personalInstructions(folder: string): Promise<string | undefined> {
  const texts = await Promise.all(['CLAUDE.md', 'AGENTS.md'].map((name) => safeReadFile(path.join(folder, name))))
  const said = new Set(texts.flatMap((text) => text?.trim() ? [text] : []))
  return said.size ? [...said].join('\n\n') : undefined
}

async function userData(budget: ResourceBudget): Promise<SyncUserData> {
  const home = bridgeHome()
  const componentSources: Record<string, string> = {}
  const off = switchedOff()

  // User skills and plugin skills share one body, hence one resource budget.
  const localSkills = readEntrypointMd(home.skills, 'skills', componentSources, undefined, budget, off)
  const [skills, agents, commands, plugins, claudeMd, toolHookPlugins, rules] = await Promise.all([
    localSkills,
    readEntrypointMd(home.agents, 'agents', undefined, undefined, undefined, off),
    readEntrypointMd(home.commands, 'commands', componentSources, undefined, undefined, off),
    buildPluginSnapshots(undefined, budget, localSkills),
    personalInstructions(home.root),
    scopedToolHookPlugins(),
    readEntrypointMd(home.rules, 'commands'),
  ])
  return {
    skills,
    rules,
    agents,
    commands,
    plugins,
    settings: userSettingsText(),
    claudeMd,
    toolHookPlugins,
    componentSources: orderedFiles(componentSources),
  }
}

/** Plugins are sent with a project only when they are not simply the person's
 *  own, which the user's upload brings: a copy for every folder of megabytes
 *  that the server writes and checks again. `everything` is for a server that
 *  does not know the reference. */
async function projectData(projectPath: string, budget: ResourceBudget, everything: boolean): Promise<SyncProjectData> {
  const userPlugins = !everything && await sharesUserPlugins(projectPath)
  const dir = projectClaudeDir(projectPath)
  const componentSources: Record<string, string> = {}
  const components = async (folder: string, kind: 'skills' | 'agents' | 'commands', sources = {}, resources?: ResourceBudget) =>
    dir ? readEntrypointMd(path.join(dir, folder), kind, sources, undefined, resources) : {}
  const inside = async (file: string, read = safeReadFile) => dir ? read(path.join(dir, file)) : undefined
  const localSkills = components('skills', 'skills', componentSources, budget)

  const [
    skills,
    rules,
    agents,
    commands,
    settings,
    local,
    allowedHooks,
    claudeMd,
    dotClaudeMd,
    claudeJson,
    agentsMd,
    dotAgentsMd,
    toolHookPlugins,
    plugins,
  ] = await Promise.all([
    localSkills,
    components('rules', 'commands'), // rules: flat .md, treat like commands
    components('agents', 'agents'),
    components('commands', 'commands', componentSources),
    inside('settings.json'),
    inside('settings.local.json', localSettings),
    publishedProjectHooks(projectPath),
    safeReadFile(path.join(projectPath, 'CLAUDE.md')),
    inside('CLAUDE.md'),
    // In the home folder Claude Code keeps the person's connectors and account in it.
    dir ? safeReadFile(path.join(projectPath, '.claude.json')) : undefined,
    safeReadFile(path.join(projectPath, 'AGENTS.md')),
    inside('AGENTS.md'),
    scopedToolHookPlugins(projectPath),
    userPlugins ? undefined : buildPluginSnapshots(projectPath, budget, localSkills),
  ])
  return {
    componentSources: orderedFiles(componentSources),
    skills,
    rules,
    agents,
    commands,
    settings: withoutHooks(settings),
    localSettings: local,
    allowedHooks,
    claudeMd,
    dotClaudeMd,
    claudeJson,
    agentsMd,
    dotAgentsMd,
    projectPath,
    toolHookPlugins,
    ...(userPlugins ? { userPlugins } : { plugins }),
  }
}

export function syncUserData(serverUrl: string, token: string, options?: { force: boolean }): Promise<SyncResult> {
  return publishSync(syncTarget(serverUrl, token), { collect: userData, force: options?.force })
}

export function syncProjectData(
  serverUrl: string, token: string, projectPath: string, options?: { force: boolean },
): Promise<SyncResult> {
  return publishSync(syncTarget(serverUrl, token), { projectPath, collect: (budget, everything) => projectData(projectPath, budget, everything), force: options?.force })
}

// A late refresh must see edits made during an earlier upload. Each scope
// shares only work that has not started collecting files yet.
export async function refreshComponents(serverUrl: string, token: string, cwd?: string): Promise<void> {
  const uploads = [syncUserData(serverUrl, token, { force: true })]
  if (cwd) uploads.push(syncProjectData(serverUrl, token, cwd, { force: true }))
  for (const result of await Promise.all(uploads)) {
    if (!result.ok) throw new Error(result.error ?? 'Component publication failed')
  }
}
