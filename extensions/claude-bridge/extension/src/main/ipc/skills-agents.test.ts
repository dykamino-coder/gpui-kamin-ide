import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ handlers: new Map<string, Function>(), plugins: vi.fn() }))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: Function) => fixture.handlers.set(name, handler) },
  shell: {},
}))
vi.mock('../plugin-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../plugin-helpers')>()),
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
  put('.claude/commands/nested/user.md', '---\nname: User label\n---\nUSER')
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
