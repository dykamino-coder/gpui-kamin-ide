// A skill, command or agent changed on disk reaches the open chats: by the person, by
// `git pull`, by an agent. One watch for each folder, however many chats use it.
import path from 'node:path'
import { bridgeHome, projectClaudeDir } from '../bridge-home'
import { extensionsTouched } from '../extensions/changes'
import { invalidateSkillsCache } from '../ipc/skills-agents'
import { syncProjectData, syncUserData } from '../sync/sync-client'
import type { TabManager } from '../tab-manager'
import type { Tab } from '../tabs/tab'
import { FolderWatch } from './folder-watch'
import { treeWatcher } from '../../tree-watcher'

const HOME = ''
/** Windows writes one folder in several ways. */
const same = (folder: string): string => {
  const full = path.resolve(folder)
  return process.platform === 'win32' ? full.toLowerCase() : full
}

/** Follows the tabs until the returned call. A chat that is not started yet uploads its folders when it is. */
export function publishChangedComponents(tabs: Pick<TabManager, 'listTabs' | 'getTab' | 'onDidChangeTabs'>): () => void {
  const trees = process.platform === 'win32' ? treeWatcher() : undefined
  if (trees === null) {
    // The system's own watches would keep a project with an open chat from being renamed.
    console.info('[components] kamin-search.exe is not here: open chats learn of new components when they are opened again')
    return () => {}
  }
  const watches = new Map<string, FolderWatch>()

  const started = (): Tab[] => tabs.listTabs().flatMap(({ id }) => {
    const tab = tabs.getTab(id)
    return tab && tab.waits !== 'dormant' && tab.waits !== 'manual' && tab.config.serverUrl && tab.config.token ? [tab] : []
  })

  const publish = (key: string): void => {
    // The lists in the pages are read anew too.
    invalidateSkillsCache()
    extensionsTouched()
    const uploads = new Map<string, () => Promise<unknown>>()
    for (const { config: { serverUrl, token, cwd } } of started()) {
      if (key === HOME) uploads.set(JSON.stringify([serverUrl, token]), () => syncUserData(serverUrl, token, { force: true }))
      else if (cwd && same(cwd) === key)
        uploads.set(JSON.stringify([serverUrl, token, cwd]), () => syncProjectData(serverUrl, token, cwd, { force: true }))
    }
    // A failed upload tells the person itself, and the next connection repeats it.
    for (const upload of uploads.values())
      void upload().catch((error) => console.warn('[components] Changed components were not published:', String(error)))
  }

  const follow = (): void => {
    const wanted = new Map<string, () => FolderWatch>()
    for (const { config: { cwd } } of started()) {
      wanted.set(HOME, () => new FolderWatch(bridgeHome().root, '', () => publish(HOME), trees))
      const dir = cwd && projectClaudeDir(cwd)
      if (!dir) continue
      const key = same(cwd)
      wanted.set(key, () => new FolderWatch(path.dirname(dir), path.basename(dir), () => publish(key), trees))
    }
    for (const [key, watch] of watches) {
      if (wanted.has(key)) continue
      watch.close()
      watches.delete(key)
    }
    for (const [key, open] of wanted) if (!watches.has(key)) watches.set(key, open())
  }

  const unfollow = tabs.onDidChangeTabs(follow)
  follow()
  return () => {
    unfollow()
    for (const watch of watches.values()) watch.close()
    watches.clear()
  }
}
