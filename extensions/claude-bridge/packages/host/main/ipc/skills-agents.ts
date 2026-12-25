import type { SkillItem } from '@kamin/bridge-contracts/skill-item'
import { ipcMain, shell, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import path from 'node:path'
import { bridgeHome } from '../bridge-home'
import { scanAgents } from '../components/agents'
import { scanOutputStyles } from '../components/output-styles'
import { scanSkills } from '../components/skills'
import { copyComponent, setComponentEnabled } from '../components/user-components'
import { resetSyncTimers } from '../sync/sync-publication'
import type { TabManager } from '../tab-manager'
import { readCatalogText } from './catalog-read'
import { createSkillFile, deleteSkillFile, type SkillRoots } from './skill-files'

export interface SkillsAgentsContext {
  getTabManager: () => TabManager | null
  getUserCwd: () => string | null
}

// A replaced or invalidated request cannot repopulate the cache.
let skillsCache: { cwd: string | null; expires: number; request: Promise<SkillItem[]> } | undefined

export function invalidateSkillsCache(): void {
  skillsCache = undefined
}

/** The next chat to start gets the change, also within a minute of the last upload. */
function changed(): void {
  invalidateSkillsCache()
  resetSyncTimers()
}

function skillRoots(cwd: string | null): SkillRoots {
  return {
    projectClaudeDir: cwd ? path.join(cwd, '.claude') : null,
    userDir: bridgeHome().root,
  }
}

/** Settings views share a 30-second scan and its concurrent requests. */
function cachedSkills(cwd: string | null): Promise<SkillItem[]> {
  if (skillsCache && skillsCache.cwd === cwd && Date.now() < skillsCache.expires) return skillsCache.request
  const request = scanSkills(cwd).then(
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
  ipcMain.handle('skills:list', async (_event, tabId?: string) => {
    if (tabId === undefined) return cachedSkills(ctx.getUserCwd())
    // A chat's own help always reads its folder anew.
    const tab = ctx.getTabManager()?.getTab(tabId)
    // The page may ask while the chat is closing; nobody is left to read a failure.
    if (!tab) return []
    return (await scanSkills(tab.config.cwd ?? null)).filter(({ enabled }) => enabled !== false)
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
    changed()
    return created
  })

  ipcMain.handle('skills:delete', (_event: IpcMainInvokeEvent, skillPath: string) => {
    deleteSkillFile(skillRoots(ctx.getUserCwd()), skillPath)
    changed()
  })

  ipcMain.handle('components:set-enabled', (_event: IpcMainInvokeEvent, file: string, enabled: boolean) => {
    setComponentEnabled(file, enabled)
    changed()
  })

  ipcMain.handle('components:copy', async (_event: IpcMainInvokeEvent, file: string) => {
    await copyComponent(file)
    changed()
  })

  ipcMain.handle('skills:open', (_event: IpcMainInvokeEvent, filePath: string) => {
    shell.openPath(filePath)
  })

  ipcMain.handle('skills:show-in-folder', (_event: IpcMainInvokeEvent, filePath: string) => {
    shell.showItemInFolder(filePath)
  })

  ipcMain.handle('skills:read', async (_event: IpcMainInvokeEvent, filePath: string) => {
    try {
      return await readCatalogText(filePath)
    } catch {
      return null
    }
  })
}
