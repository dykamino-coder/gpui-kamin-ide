import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ handlers: new Map<string, Function>(), plugins: vi.fn() }))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: Function) => fixture.handlers.set(name, handler) },
  shell: {},
}))
vi.mock('../plugins/enabled', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../plugins/enabled')>()),
  listEnabledInstalledPlugins: fixture.plugins,
}))
import { registerSkillsAgentsIPC } from './skills-agents'

let root: string | undefined
afterEach(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = undefined
  vi.restoreAllMocks()
  fixture.handlers.clear()
})

it('discovers the same canonical user, project and enabled plugin commands as the executor', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-component-menu-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  const cwd = path.join(root, 'project')
  const plugin = path.join(root, 'plugin')
  function put(relative: string, text: string) {
    const file = path.join(root!, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  put('.kbridge/commands/nested/user.md', '---\nname: User label\n---\nUSER')
  put('project/.claude/commands/nested/project.md', '---\nname: Project label\n---\nPROJECT')
  put('project/.claude/skills/folder/skill.md', '---\nname: actual-skill\n---\nSKILL')
  put('plugin/.claude-plugin/plugin.json', JSON.stringify({ name: 'package' }))
  put('plugin/commands/nested/task.md', '---\nname: Plugin label\n---\nPLUGIN')
  put('plugin/skills/folder/SKILL.md', '---\nname: plugin-skill\n---\nSKILL')
  fixture.plugins.mockImplementation(async ({ cwd: requested }: { cwd: string }) =>
    requested === cwd ? [{ name: 'package', marketplace: 'local', installPath: plugin }] : [],
  )
  registerSkillsAgentsIPC({
    getUserCwd: () => cwd,
    getTabManager: () =>
      ({ getTab: (id: string) => ({ config: { cwd: id === 'active' ? cwd : path.join(root!, 'disabled') } }) }) as any,
  })
  const rows = await fixture.handlers.get('skills:list')!({}, 'active')
  expect(rows.map((r: any) => [r.source, r.name])).toEqual(
    expect.arrayContaining([
      ['user', 'nested/user'],
      ['project', 'nested/project'],
      ['project', 'actual-skill'],
      ['plugin:package', 'nested/task'],
      ['plugin:package', 'plugin-skill'],
    ]),
  )
  expect(rows.some((r: any) => r.name.includes('label'))).toBe(false)
  const disabled = await fixture.handlers.get('skills:list')!({}, 'disabled')
  expect(disabled.some((r: any) => r.source.startsWith('plugin:'))).toBe(false)
})

it('agents: an unreadable agents folder, agent file or plugin list fails the listing instead of hiding agents', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-agents-errors-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  fs.mkdirSync(path.join(root, '.kbridge', 'agents'), { recursive: true })
  fs.writeFileSync(path.join(root, '.kbridge', 'agents', 'helper.md'), '---\nname: helper\ndescription: helps\n---\n')
  registerSkillsAgentsIPC({ getUserCwd: () => '', getTabManager: () => null as any })
  const list = () => fixture.handlers.get('agents:list')!({})
  expect((await list()).map((agent: any) => agent.name)).toEqual(['helper'])

  const readdir = fs.promises.readdir
  const denied = (target: unknown) => String(target).endsWith(path.join('.kbridge', 'agents'))
  const spy = vi.spyOn(fs.promises, 'readdir').mockImplementation(((target: any, options: any) => denied(target)
    ? Promise.reject(Object.assign(new Error('EACCES: agents folder'), { code: 'EACCES' })) : readdir(target, options)) as any)
  await expect(list()).rejects.toThrow(/EACCES/)
  spy.mockRestore()

  const readFile = fs.promises.readFile
  const fileSpy = vi.spyOn(fs.promises, 'readFile').mockImplementation(((target: any, options: any) => String(target).endsWith('helper.md')
    ? Promise.reject(Object.assign(new Error('EIO: agent file'), { code: 'EIO' })) : readFile(target, options)) as any)
  await expect(list()).rejects.toThrow(/EIO/)
  fileSpy.mockRestore()

  fs.mkdirSync(path.join(root, '.kbridge', 'plugins'), { recursive: true })
  fs.writeFileSync(path.join(root, '.kbridge', 'plugins', 'installed_plugins.json'), '{ broken')
  await expect(list()).rejects.toThrow(/installed_plugins/)
})

it('lists a skill whose folder is a link and passes over a link to nothing', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-linked-skill-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  const installed = path.join(root, '.agents/skills/linked')
  const skills = path.join(root, '.kbridge/skills')
  fs.mkdirSync(installed, { recursive: true })
  fs.mkdirSync(skills, { recursive: true })
  fs.writeFileSync(path.join(installed, 'SKILL.md'), '---\nname: linked\n---\nSKILL')
  fs.symlinkSync(installed, path.join(skills, 'linked'), 'junction')
  fs.symlinkSync(path.join(root, 'gone'), path.join(skills, 'gone'), 'junction')
  fixture.plugins.mockResolvedValue([])
  registerSkillsAgentsIPC({ getUserCwd: () => null, getTabManager: () => ({ getTab: () => ({ config: {} }) }) as any })
  const rows = await fixture.handlers.get('skills:list')!({}, 'tab')
  expect(rows.map((row: any) => [row.source, row.name])).toEqual([['user', 'linked']])
})
