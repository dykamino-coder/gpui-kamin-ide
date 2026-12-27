import path from 'node:path'
import fs from 'node:fs'
import { getProjectSyncDir, getUserSyncDir } from '../sync/storage'
import { replaceSkillsOverlay, type ConfigurationRejection, type SkillRenderer } from './skills-snapshot'

// A nonempty or unreadable root still requires normal discovery through
// ListWorkspaceSkills. Never walk a whole plugin tree on the prompt path.
export function mayHaveSyncedSkills(tokenHash: string, cwd?: string): boolean {
  try {
    const { user, project, pluginRoot } = userConfigSnapshot(tokenHash, cwd)
    for (const root of [path.join(user, 'skills'), project && path.join(project, 'skills'), pluginRoot]) {
      if (!root) continue
      const stat = fs.lstatSync(root, { throwIfNoEntry: false })
      if (!stat) continue
      if (!stat.isDirectory()) return true
      const dir = fs.opendirSync(root, { bufferSize: 1 })
      try {
        if (dir.readSync()) return true
      } finally {
        dir.closeSync()
      }
    }
    return false
  } catch {
    return true
  }
}

/** One authenticated snapshot and precedence for every engine adapter. */
export interface UserConfigRoots {
  user: string
  project?: string
}

/** Hooks of a project that the person allowed. Only the client writes this name:
 *  what a repository's own settings say never counts as allowed. */
export const ALLOWED_HOOKS_FILE = 'allowed-hooks.json'

/** A project's synced settings; the person's own file comes after the shared one and wins. */
export function projectSettingsFiles(project: string): string[] {
  return ['settings.json', 'settings.local.json', ALLOWED_HOOKS_FILE].map((file) => path.join(project, file))
}

export function userConfigSnapshot(tokenHash: string, cwd?: string, roots?: UserConfigRoots) {
  const user = roots?.user ?? getUserSyncDir(tokenHash)
  const project = roots ? roots.project : cwd ? getProjectSyncDir(tokenHash, cwd) : undefined
  const pluginOwner = project && fs.existsSync(path.join(project, 'plugins.json')) ? project : user
  return {
    user,
    project,
    settings: [path.join(user, 'settings.json'), ...(project ? projectSettingsFiles(project) : [])],
    plugins: path.join(pluginOwner, 'plugins.json'),
    pluginRoot: path.join(pluginOwner, 'plugins'),
    overlay(destination: string, component: string, reject?: ConfigurationRejection, render?: SkillRenderer) {
      replaceSkillsOverlay(
        destination,
        path.join(user, component),
        project && path.join(project, component),
        reject,
        render,
        component !== 'skills',
      )
    },
  }
}
