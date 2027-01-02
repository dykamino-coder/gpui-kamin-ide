// A chat whose folder went away opens as before. It is the person who has to know
// that its agent can run nothing until the folder is back.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChatFolders } from './chat-folders'
import type { Tab } from './main/tabs/tab'

let root: string, shop: string, folders: ChatFolders
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'chat-folders-')))
  shop = path.join(root, 'shop')
  mkdirSync(shop)
})
afterEach(() => { folders.dispose(); rmSync(root, { recursive: true, force: true }) })

function chat(cwd: string) {
  const tab = { id: 'a', config: { cwd } } as Tab
  const told = vi.fn(), back = vi.fn()
  folders = new ChatFolders({ getTab: id => (id === tab.id ? tab : undefined), getActiveTabId: () => tab.id,
    notifyTabListChanged: () => told(tab.folderLost), acts: { isBeside: () => false } }, back)
  folders.observe('tab:created', [{ id: 'a' }])
  return { tab, told, back }
}
const settle = () => new Promise(resolve => setTimeout(resolve, 60))

it('says that the folder is gone when the chat opens, and is silent of one that is there', async () => {
  rmSync(shop, { recursive: true })
  const gone = chat(shop)
  await expect.poll(() => gone.tab.folderLost).toBe('gone')
  folders.observe('session:activity', ['a'])
  await settle()
  expect(gone.told).toHaveBeenCalledTimes(1)
  folders.dispose()
  for (const cwd of [root, '']) {
    const there = chat(cwd)
    await settle()
    expect(there.tab.folderLost).toBeUndefined()
    expect(there.told).not.toHaveBeenCalled()
  }
})

it('notices a folder removed under an open chat while the next message is written, and its return', async () => {
  const { tab, back } = chat(shop)
  await settle()
  rmSync(shop, { recursive: true })
  folders.observe('workspace:draft:state', ['a', {}])
  await expect.poll(() => tab.folderLost).toBe('gone')
  expect(back).not.toHaveBeenCalled()
  mkdirSync(shop)
  // Nobody has to click or type for it.
  await expect.poll(() => tab.folderLost, { timeout: 5_000 }).toBeUndefined()
  expect(back.mock.calls).toEqual([[tab]])
})
