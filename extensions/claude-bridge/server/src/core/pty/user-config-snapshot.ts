import path from 'node:path'
import { getProjectSyncDir, getUserSyncDir } from '../sync/storage'
import { replaceSkillsOverlay } from './skills-snapshot'

/** One authenticated snapshot and precedence for every engine adapter. */
export function userConfigSnapshot(tokenHash: string, cwd?: string) {
  const user = getUserSyncDir(tokenHash)
  const project = cwd ? getProjectSyncDir(tokenHash, cwd) : undefined
  return {
    user,
    project,
    settings: [path.join(user, 'settings.json'), ...(project ? [path.join(project, 'settings.json')] : [])],
    plugins: path.join(user, 'plugins.json'),
    overlay(destination: string, component: string) {
      replaceSkillsOverlay(destination, path.join(user, component), project && path.join(project, component))
    },
  }
}
