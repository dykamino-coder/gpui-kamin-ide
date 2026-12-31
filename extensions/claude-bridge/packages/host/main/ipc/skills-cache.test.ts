import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ipcHandlers = vi.hoisted(() => new Map<string, (...args: any[]) => unknown>())
const trashItem = vi.hoisted(() => vi.fn<(file: string, recursive: boolean) => Promise<void>>())

vi.mock('@kaminide/host-compat', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => unknown) => ipcHandlers.set(channel, handler),
  },
  shell: {
    trashItem,
    openPath: vi.fn(),
    showItemInFolder: vi.fn(),
  },
}))

import { invalidateSkillsCache, registerSkillsAgentsIPC } from './skills-agents'

describe('skills:list cache invalidation', () => {
  let root: string
  let project: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'kamin-skills-cache-'))
    trashItem.mockReset().mockImplementation(file => fs.promises.rename(file, path.join(root, 'trash')))
    project = path.join(root, 'project')
    const home = path.join(root, 'home')
    fs.mkdirSync(project, { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    vi.spyOn(os, 'homedir').mockReturnValue(home)
    ipcHandlers.clear()
    invalidateSkillsCache()
    registerSkillsAgentsIPC({ getTabManager: () => null, getUserCwd: () => project })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(root, { recursive: true, force: true })
  })

  async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    const handler = ipcHandlers.get(channel)
    if (!handler) throw new Error(`Missing IPC handler ${channel}`)
    return await handler({ sender: { send: () => {} } }, ...args) as T
  }

  it.each([true, false])('isolates project changes with an unfinished scan: %s', async pending => {
    await invoke('skills:create', 'first', 'First')
    const first = invoke<{ name: string }[]>('skills:list')
    if (!pending) await first
    project = path.join(root, 'another')
    const [a, b] = await Promise.all([first, invoke('skills:list')])
    expect(a.map(row => row.name)).toEqual(['first'])
    expect(b).toEqual([])
    expect(await invoke('skills:list')).toEqual([])
  })

  it('keeps simultaneous command reads bounded while preserving every entry', async () => {
    const dir = path.join(project, '.claude', 'commands')
    fs.mkdirSync(dir, { recursive: true })
    for (let i = 0; i < 128; ++i) fs.writeFileSync(path.join(dir, i + '.md'), 'Command ' + i)
    const read = fs.promises.readFile.bind(fs.promises)
    let active = 0, peak = 0
    vi.spyOn(fs.promises, 'readFile').mockImplementation((async (p: string, encoding: 'utf8') => {
      if (path.dirname(p) !== dir) return read(p, encoding)
      peak = Math.max(peak, ++active)
      try { return await read(p, encoding) } finally { active-- }
    }) as typeof read)
    expect(await invoke('skills:list')).toHaveLength(128)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(16)
  })

  it('refreshes immediately after create and delete instead of serving the 30s cache', async () => {
    expect(await invoke<any[]>('skills:list')).toEqual([])

    const created = await invoke<{ path: string }>('skills:create', 'fresh-skill', '# Fresh skill')
    expect((await invoke<any[]>('skills:list')).map(row => row.name)).toContain('fresh-skill')

    await invoke('skills:delete', created.path)
    expect((await invoke<any[]>('skills:list')).map(row => row.name)).not.toContain('fresh-skill')
  })

  it('creates a project skill directory, not a legacy command, and lists it as project', async () => {
    const created = await invoke<{ path: string }>('skills:create', 'Review Code', '# Review the diff')

    expect(created.path).toBe(path.join(project, '.claude', 'skills', 'review-code', 'SKILL.md'))
    expect(fs.existsSync(path.join(project, '.claude', 'commands'))).toBe(false)
    const row = (await invoke<any[]>('skills:list')).find(r => r.name === 'review-code')
    expect(row).toMatchObject({ source: 'project', description: 'Review the diff', path: created.path })
  })

  it('creates a user skill instead of writing into the host process cwd when no folder is open', async () => {
    ipcHandlers.clear()
    registerSkillsAgentsIPC({ getTabManager: () => null, getUserCwd: () => null })

    const created = await invoke<{ path: string }>('skills:create', 'no-folder', 'Do it')

    expect(created.path).toBe(path.join(os.homedir(), '.kbridge', 'skills', 'no-folder', 'SKILL.md'))
    expect((await invoke<any[]>('skills:list')).find(r => r.name === 'no-folder')?.source).toBe('user')
  })

  it('keeps a skill when the bin refuses it and moves its complete folder on retry', async () => {
    const created = await invoke<{ path: string }>('skills:create', 'save-me', 'My skill')
    trashItem.mockRejectedValueOnce(new Error('Bin unavailable'))
    await expect(invoke('skills:delete', created.path)).rejects.toThrow('Bin unavailable')
    expect(fs.existsSync(created.path)).toBe(true)
    await invoke('skills:delete', created.path)
    expect(trashItem).toHaveBeenCalledWith(path.dirname(created.path), true)
    expect(fs.readFileSync(path.join(root, 'trash', 'SKILL.md'), 'utf8')).toContain('My skill')
  })

  it('still lists and deletes legacy project commands', async () => {
    const commandsDir = path.join(project, '.claude', 'commands')
    fs.mkdirSync(commandsDir, { recursive: true })
    const legacy = path.join(commandsDir, 'legacy.md')
    fs.writeFileSync(legacy, '# Legacy command')

    expect((await invoke<any[]>('skills:list')).map(row => row.name)).toContain('legacy')
    await invoke('skills:delete', legacy)
    expect(trashItem).toHaveBeenCalledWith(legacy, false)
    expect(fs.existsSync(legacy)).toBe(false)
  })

  it('reads the selected conversation project afresh on each help request', async () => {
    const other = path.join(root, 'other')
    const dir = path.join(other, '.claude', 'commands')
    fs.mkdirSync(dir, { recursive: true })
    registerSkillsAgentsIPC({
      getTabManager: () => ({ getTab: (id: string) => id === 'other-tab' ? { config: { cwd: other } } : undefined }) as any,
      getUserCwd: () => project,
    })
    expect(await invoke<any[]>('skills:list', 'other-tab')).toEqual([])
    fs.writeFileSync(path.join(dir, 'fresh.md'), 'Fresh conversation command')
    expect((await invoke<any[]>('skills:list', 'other-tab')).map(row => row.name)).toEqual(['fresh'])
    expect(await invoke<any[]>('skills:list')).toEqual([])
    // A page may ask while its chat closes: neither an error toast nor another project's commands.
    fs.mkdirSync(path.join(project, '.claude', 'commands'), { recursive: true })
    fs.writeFileSync(path.join(project, '.claude', 'commands', 'settings.md'), 'Command of the settings project')
    expect(await invoke('skills:list', 'missing-tab')).toEqual([])
  })

  it('reports a help discovery failure and retries after it recovers', async () => {
    const dir = path.join(project, '.claude', 'commands')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'broken.md')
    fs.writeFileSync(file, 'Recovered')
    registerSkillsAgentsIPC({ getTabManager: () => ({ getTab: () => ({ config: { cwd: project } }) }) as any, getUserCwd: () => project })
    const read = fs.promises.readFile.bind(fs.promises)
    const spy = vi.spyOn(fs.promises, 'readFile').mockImplementation(((p: any, ...args: any[]) => {
      if (p === file) return Promise.reject(Object.assign(new Error('Permission denied'), { code: 'EACCES' }))
      return (read as any)(p, ...args)
    }) as any)
    await expect(invoke('skills:list', 'tab')).rejects.toThrow('Permission denied')
    spy.mockRestore()
    expect((await invoke<any[]>('skills:list', 'tab')).map(row => row.name)).toEqual(['broken'])
  })
})
