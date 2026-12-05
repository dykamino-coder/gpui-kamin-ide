import path from 'node:path'
import fs from 'node:fs'
import { getProjectSyncDir, getUserSyncDir } from '../sync/storage'
import { replaceSkillsOverlay, type ConfigurationRejection } from './skills-snapshot'

/** One authenticated snapshot and precedence for every engine adapter. */
export interface UserConfigRoots {
  user: string
  project?: string
}

export function userConfigSnapshot(tokenHash: string, cwd?: string, roots?: UserConfigRoots) {
  const user = roots?.user ?? getUserSyncDir(tokenHash)
  const project = roots ? roots.project : cwd ? getProjectSyncDir(tokenHash, cwd) : undefined
  const pluginOwner = project && fs.existsSync(path.join(project, 'plugins.json')) ? project : user
  return {
    user,
    project,
    settings: [path.join(user, 'settings.json'), ...(project ? [path.join(project, 'settings.json')] : [])],
    plugins: path.join(pluginOwner, 'plugins.json'),
    pluginRoot: path.join(pluginOwner, 'plugins'),
    overlay(destination: string, component: string, reject?: ConfigurationRejection) {
      replaceSkillsOverlay(destination, path.join(user, component), project && path.join(project, component), reject)
    },
  }
}
