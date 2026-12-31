import type { SkillItem } from '@kamin/bridge-contracts/skill-item'
import { ipcMain, shell, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { bridgeHome, projectClaudeDir } from '../bridge-home'
import { scanAgents } from '../components/agents'
import { scanOutputStyles } from '../components/output-styles'
import { scanSkills } from '../components/skills'
import { extensionsTouched } from '../extensions/changes'
import { resetSyncTimers } from '../sync/sync-client'
import type { TabManager } from '../tab-manager'
import { readCatalogText } from './catalog-read'
import { createSkillFile, skillTrashTarget, type SkillRoots } from './skill-files'

export interface SkillsAgentsContext {
  getTabManager: () => TabManager | null
  getUserCwd: () => string | null
}

// A replaced or invalidated request cannot repopulate the cache.
let skillsCache: { cwd: string | null; expires: number; request: Promise<SkillItem[]> } | undefined

export function invalidateSkillsCache(): void {
  skillsCache = undefined
}

/** The page's list and the next chat both read the folders anew. */
function skillsChanged(): void {
  invalidateSkillsCache()
  resetSyncTimers()
  extensionsTouched()
}

function skillRoots(cwd: string | null): SkillRoots {
  return {
    projectClaudeDir: cwd ? projectClaudeDir(cwd) : null,
    userDir: bridgeHome().root,
  }
}

/** Settings views share a 30-second scan and its concurrent requests. */
function cachedSkills(cwd: string | null): Promise<SkillItem[]> {
  if (skillsCache && skillsCache.cwd === cwd && Date.now() < skillsCache.expires) return skillsCache.request
  const request = scanSkills(cwd, skillRoots(cwd), 'settings').then(
    (rows) => {
      if (skillsCache?.request === request) skillsCache.expires = Date.now() + 30_000
      return rows
    },
    (error) => {
      if (skillsCache?.request === request) invalidateSkillsCache()
      throw error
    },
  )
  skillsCache = { cwd, request, expires: Infinity }
  return request
}

export function registerSkillsAgentsIPC(ctx: SkillsAgentsContext): void {
  ipcMain.handle('skills:list', (_event, tabId?: string) => {
    if (tabId === undefined) return cachedSkills(ctx.getUserCwd())
    // A chat's own help always reads its folder anew.
    const tab = ctx.getTabManager()?.getTab(tabId)
    // The page may ask while the chat is closing; nobody is left to read a failure.
    if (!tab) return []
    const cwd = tab.config.cwd ?? null
    return scanSkills(cwd, skillRoots(cwd))
  })

  ipcMain.handle('agents:list', () => {
    const cwd = ctx.getUserCwd()
    const projects = new Set(cwd ? [cwd] : [])
    try {
      for (const folder of ctx.getTabManager()?.getDistinctCwds() ?? []) projects.add(folder)
    } catch {
      /* tabManager may not be ready */
    }
    return scanAgents(cwd, projects)
  })

  ipcMain.handle('output-styles:list', () => scanOutputStyles())

  ipcMain.handle('skills:create', (_event: IpcMainInvokeEvent, name: string, content: string) => {
    const created = createSkillFile(skillRoots(ctx.getUserCwd()), name, content)
    skillsChanged()
    return created
  })

  ipcMain.handle('skills:delete', async (_event: IpcMainInvokeEvent, skillPath: string) => {
    const target = skillTrashTarget(skillRoots(ctx.getUserCwd()), skillPath)
    await shell.trashItem(target.path, target.recursive)
    skillsChanged()
  })

  ipcMain.handle('skills:open', (_event: IpcMainInvokeEvent, filePath: string) => shell.openPath(filePath))

  ipcMain.handle('skills:show-in-folder', (_event: IpcMainInvokeEvent, filePath: string) =>
    shell.showItemInFolder(filePath))

  /** Null: the file is no longer there. Any other failure is told to the page. */
  ipcMain.handle('skills:read', (_event: IpcMainInvokeEvent, filePath: string) => readCatalogText(filePath))
}
