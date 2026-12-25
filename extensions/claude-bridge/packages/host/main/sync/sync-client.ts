// ============================================================================
// Sync Client — uploads user-level and project-level files to bridge server
// ============================================================================

import fs from 'fs'
import path from 'path'
import { claudeHome } from '../bridge-home'
import { publishSync, syncTarget, type SyncResult } from './sync-publication'
import type { SyncUserData, SyncProjectData } from '../../shared/sync-types'
import { userComponents, type ComponentKind } from '../components/user-components'
import { userSettingsText } from '../hooks/user-hooks'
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

/** Adds the entrypoints of a folder to `result`, with client provenance. */
async function readEntries(
  result: Record<string, string>,
  baseDir: string,
  kind: 'skills' | 'agents' | 'commands',
  componentSources: Record<string, string>,
  prefix: string,
  skip?: (relative: string) => boolean,
): Promise<void> {
  await walkComponentTree(baseDir, kind === 'commands', async (entry, full) => {
    if (skip?.(path.relative(baseDir, full))) return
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
}

/** Publish entrypoints and bounded, non-executable text resources with client provenance. */
export async function readEntrypointMd(
  baseDir: string,
  kind: 'skills' | 'agents' | 'commands',
  componentSources: Record<string, string> = {},
  prefix = kind + '/',
  budget: ResourceBudget = createResourceBudget(),
): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  await readEntries(result, baseDir, kind, componentSources, prefix)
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

/** What the person has on, of Bridge and of Claude Code together. */
async function userEntrypoints(kind: ComponentKind, sources: Record<string, string> = {}, budget?: ResourceBudget): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  for (const { dir, state } of userComponents(kind)) {
    await readEntries(result, dir, kind === 'rules' ? 'commands' : kind, sources, `${kind}/`, (relative) => state(relative) !== 'on')
  }
  const files = orderedFiles(result)
  if (budget) await attachSkillResources(files, sources, budget)
  return files
}

async function userData(budget: ResourceBudget): Promise<SyncUserData> {
  const home = claudeHome()
  const componentSources: Record<string, string> = {}

  // User skills and plugin skills share one body, hence one resource budget.
  const localSkills = userEntrypoints('skills', componentSources, budget)
  const [skills, agents, commands, plugins, settings, claudeMd, agentsMd, toolHookPlugins, rules] = await Promise.all([
    localSkills,
    userEntrypoints('agents'),
    userEntrypoints('commands', componentSources),
    buildPluginSnapshots(undefined, budget, localSkills),
    userSettingsText(),
    safeReadFile(path.join(home.root, 'CLAUDE.md')),
    safeReadFile(path.join(home.root, 'AGENTS.md')),
    scopedToolHookPlugins(),
    userEntrypoints('rules'),
  ])
  return {
    skills,
    rules,
    agents,
    commands,
    plugins,
    settings,
    claudeMd,
    agentsMd,
    toolHookPlugins,
    componentSources: orderedFiles(componentSources),
  }
}

async function projectData(projectPath: string, budget: ResourceBudget): Promise<SyncProjectData> {
  const dotClaudeDir = path.join(projectPath, '.claude')
  const componentSources: Record<string, string> = {}
  const localSkills = readEntrypointMd(path.join(dotClaudeDir, 'skills'), 'skills', componentSources, undefined, budget)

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
    readEntrypointMd(path.join(dotClaudeDir, 'rules'), 'commands'), // rules: flat .md, treat like commands
    readEntrypointMd(path.join(dotClaudeDir, 'agents'), 'agents'),
    readEntrypointMd(path.join(dotClaudeDir, 'commands'), 'commands', componentSources),
    safeReadFile(path.join(dotClaudeDir, 'settings.json')),
    localSettings(path.join(dotClaudeDir, 'settings.local.json')),
    publishedProjectHooks(projectPath),
    safeReadFile(path.join(projectPath, 'CLAUDE.md')),
    safeReadFile(path.join(dotClaudeDir, 'CLAUDE.md')),
    safeReadFile(path.join(projectPath, '.claude.json')),
    safeReadFile(path.join(projectPath, 'AGENTS.md')),
    safeReadFile(path.join(dotClaudeDir, 'AGENTS.md')),
    scopedToolHookPlugins(projectPath),
    buildPluginSnapshots(projectPath, budget, localSkills),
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
    plugins,
  }
}

export function syncUserData(serverUrl: string, token: string, options?: { force: boolean }): Promise<SyncResult> {
  return publishSync(syncTarget(serverUrl, token), { collect: userData, force: options?.force })
}

export function syncProjectData(
  serverUrl: string, token: string, projectPath: string, options?: { force: boolean },
): Promise<SyncResult> {
  return publishSync(syncTarget(serverUrl, token), { projectPath, collect: budget => projectData(projectPath, budget), force: options?.force })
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
