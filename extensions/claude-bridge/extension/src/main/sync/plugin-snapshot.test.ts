import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ enabled: vi.fn(), manifest: vi.fn() }))
vi.mock('../plugin-helpers', () => ({
  listEnabledInstalledPlugins: mocks.enabled,
  readEffectivePluginManifest: mocks.manifest,
  pluginSkillRefs: () => ['skills'],
  substituteUserConfig: (text: string) => text,
}))
vi.mock('../plugin-monitors', () => ({ buildMonitorTriggerHooks: async () => ({}) }))
vi.mock('./plugin-modules', () => ({ collectPluginModuleTree: async () => undefined }))

import { buildPluginSnapshots } from './plugin-snapshot'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

it('uses actual project enablement and the installation selected for that project', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-profile-'))
  roots.push(home)
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  const a = path.join(home, 'project-a')
  const b = path.join(home, 'project-b')
  const userRoot = path.join(home, 'user-install')
  const projectRoot = path.join(home, 'project-install')
  for (const [root, body] of [[userRoot, 'USER_RULE'], [projectRoot, 'PROJECT_RULE']]) {
    fs.mkdirSync(path.join(root!, 'rules'), { recursive: true })
    fs.writeFileSync(path.join(root!, 'rules/review.md'), body!)
  }
  fs.mkdirSync(path.join(home, '.claude/plugins'), { recursive: true })
  fs.writeFileSync(path.join(home, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'review@local': true } }))
  fs.writeFileSync(path.join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
    'review@local': [
      { scope: 'project', projectPath: a, installPath: projectRoot },
      { scope: 'user', installPath: userRoot },
    ],
  } }))
  fs.mkdirSync(path.join(b, '.claude'), { recursive: true })
  fs.writeFileSync(path.join(b, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'review@local': false } }))
  const actual = await vi.importActual<typeof import('../plugin-helpers')>('../plugin-helpers')
  mocks.enabled.mockImplementation(actual.listEnabledInstalledPlugins)
  mocks.manifest.mockResolvedValue({ name: 'review' })
  expect((await buildPluginSnapshots(a))['review@local']?.rules?.['review.md']).toContain('PROJECT_RULE')
  expect(await buildPluginSnapshots(b)).toEqual({})
  expect((await buildPluginSnapshots(path.join(home, 'project-c')))['review@local']?.rules?.['review.md']).toContain('USER_RULE')
})

it('collects rules from the enabled installation for this project and sends an explicit empty override', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-scoped-plugin-'))
  roots.push(root)
  fs.mkdirSync(path.join(root, 'rules'))
  fs.writeFileSync(path.join(root, 'rules', 'review.md'), '---\npaths: src/**\n---\nPROJECT_PLUGIN_RULE')
  mocks.enabled.mockImplementation(async ({ cwd }: { cwd?: string }) => cwd === '/work/disabled' ? [] : [{
    key: 'review@local', name: 'review', marketplace: 'local', installPath: root,
  }])
  mocks.manifest.mockResolvedValue({ name: 'review' })

  const enabled = await buildPluginSnapshots('/work/enabled')
  expect(enabled['review@local']?.sourceRoot).toBe(root)
  expect(enabled['review@local']?.rules?.['review.md']).toContain('PROJECT_PLUGIN_RULE')
  expect(await buildPluginSnapshots('/work/disabled')).toEqual({})
  expect(mocks.enabled.mock.calls).toEqual([[{ cwd: '/work/enabled' }], [{ cwd: '/work/disabled' }]])
})
