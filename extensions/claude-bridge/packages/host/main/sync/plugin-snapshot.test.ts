import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ enabled: vi.fn(), manifest: vi.fn() }))
vi.mock('../plugins/enabled', () => ({ listEnabledInstalledPlugins: mocks.enabled }))
vi.mock('../plugins/effective-manifest', () => ({
  readEffectivePluginManifest: mocks.manifest,
  pluginSkillRefs: () => ['skills'],
}))
vi.mock('../plugins/options', () => ({ substituteUserConfig: (text: string) => text }))
vi.mock('../plugins/monitors/declarations', () => ({ buildMonitorTriggerHooks: async () => ({}) }))
vi.mock('./plugin-modules', () => ({ collectPluginModuleTree: async () => undefined }))

import { createResourceBudget } from '@kamin/bridge-contracts/component-limits'
import { buildPluginSnapshots } from './plugin-snapshot'
import { readEntrypointMd } from './sync-client'

const roots: string[] = []
it('publishes skill neighbors and their original policy paths from every source', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-component-tree-'))
  roots.push(root)
  for (const source of ['user', 'project', 'plugin']) {
    const base = path.join(root, source)
    fs.mkdirSync(path.join(base, 'skills/a/references'), { recursive: true })
    fs.writeFileSync(path.join(base, 'skills/a/SKILL.md'), 'Read references/check.md')
    fs.writeFileSync(path.join(base, 'skills/a/references/check.md'), `${source}_RESOURCE`)
    if (source === 'plugin') {
      mocks.enabled.mockResolvedValue([{ key: 'p@local', name: 'p', marketplace: 'local', installPath: base }])
      mocks.manifest.mockResolvedValue({
        name: 'p',
        commands: {
          inline: { content: 'INLINE' },
          nested: { source: './command.md' },
          escape: { source: '../outside.md', content: 'MUST_NOT_PUBLISH' },
        },
      })
      fs.mkdirSync(path.join(base, '.claude-plugin'), { recursive: true })
      fs.writeFileSync(path.join(base, 'command.md'), 'FROM_FILE')
      const snapshot = (await buildPluginSnapshots(root))['p@local']!
      expect(snapshot.skills?.['a/references/check.md']).toContain('plugin_RESOURCE')
      expect(snapshot.componentSources?.['skills/a/references/check.md']).toBe(
        path.join(base, 'skills/a/references/check.md'),
      )
      expect(snapshot.commands?.['inline.md']).toContain('INLINE')
      expect(snapshot.commands?.['nested.md']).toContain('FROM_FILE')
      expect(snapshot.commands?.['escape.md']).toBeUndefined()
      expect(snapshot.componentSources?.['commands/inline.md']).toBe(path.join(base, '.claude-plugin/plugin.json'))
    } else {
      const sources: Record<string, string> = {}
      const files = await readEntrypointMd(path.join(base, 'skills'), 'skills', sources)
      expect(files['a/references/check.md']).toContain(`${source}_RESOURCE`)
      expect(sources['skills/a/references/check.md']).toBe(path.join(base, 'skills/a/references/check.md'))
    }
  }
})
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
  for (const [root, body] of [
    [userRoot, 'USER_RULE'],
    [projectRoot, 'PROJECT_RULE'],
  ]) {
    fs.mkdirSync(path.join(root!, 'rules'), { recursive: true })
    fs.writeFileSync(path.join(root!, 'rules/review.md'), body!)
  }
  fs.mkdirSync(path.join(home, '.kbridge/plugins'), { recursive: true })
  fs.writeFileSync(
    path.join(home, '.kbridge/settings.json'),
    JSON.stringify({ enabledPlugins: { 'review@local': true } }),
  )
  fs.writeFileSync(
    path.join(home, '.kbridge/plugins/installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        'review@local': [
          { scope: 'project', projectPath: a, installPath: projectRoot },
          { scope: 'user', installPath: userRoot },
        ],
      },
    }),
  )
  fs.mkdirSync(path.join(b, '.claude'), { recursive: true })
  fs.writeFileSync(path.join(b, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'review@local': false } }))
  const actual = await vi.importActual<typeof import('../plugins/enabled')>('../plugins/enabled')
  mocks.enabled.mockImplementation(actual.listEnabledInstalledPlugins)
  mocks.manifest.mockResolvedValue({ name: 'review' })
  expect((await buildPluginSnapshots(a))['review@local']?.rules?.['review.md']).toContain('PROJECT_RULE')
  expect(await buildPluginSnapshots(b)).toEqual({})
  expect((await buildPluginSnapshots(path.join(home, 'project-c')))['review@local']?.rules?.['review.md']).toContain(
    'USER_RULE',
  )
})

it('collects rules from the enabled installation for this project and sends an explicit empty override', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-scoped-plugin-'))
  roots.push(root)
  fs.mkdirSync(path.join(root, 'rules'))
  fs.writeFileSync(path.join(root, 'rules', 'review.md'), '---\npaths: src/**\n---\nPROJECT_PLUGIN_RULE')
  mocks.enabled.mockImplementation(async ({ cwd }: { cwd?: string }) =>
    cwd === '/work/disabled'
      ? []
      : [
          {
            key: 'review@local',
            name: 'review',
            marketplace: 'local',
            installPath: root,
          },
        ],
  )
  mocks.manifest.mockResolvedValue({ name: 'review' })

  const enabled = await buildPluginSnapshots('/work/enabled')
  expect(enabled['review@local']?.sourceRoot).toBe(root)
  expect(enabled['review@local']?.rules?.['review.md']).toContain('PROJECT_PLUGIN_RULE')
  expect(await buildPluginSnapshots('/work/disabled')).toEqual({})
  expect(mocks.enabled.mock.calls).toEqual([[{ cwd: '/work/enabled' }], [{ cwd: '/work/disabled' }]])
})

// A10: every declaration shape the menu offers is published under the same names.
it.each([
  ['one object', { inline: { content: 'INLINE' }, nested: { source: './command.md' } }],
  ['array of objects', [{ inline: { content: 'INLINE' } }, { nested: { source: './command.md' } }]],
  ['array with paths and objects', ['./commands', { inline: { content: 'INLINE' }, nested: { source: './command.md' } }]],
])('publishes declared commands from %s', async (_shape, commands) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-command-shapes-'))
  roots.push(base)
  fs.writeFileSync(path.join(base, 'command.md'), 'FROM_FILE')
  mocks.enabled.mockResolvedValue([{ key: 'p@local', name: 'p', marketplace: 'local', installPath: base }])
  mocks.manifest.mockResolvedValue({ name: 'p', commands })
  const snapshot = (await buildPluginSnapshots(base))['p@local']!
  expect(snapshot.commands?.['inline.md']).toContain('INLINE')
  expect(snapshot.commands?.['nested.md']).toContain('FROM_FILE')
})

// A2n: one failing plugin is skipped; the others are still published.
it('publishes the other plugins when one plugin fails', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-isolation-'))
  roots.push(base)
  mocks.enabled.mockResolvedValue([
    { key: 'bad@local', name: 'bad', marketplace: 'local', installPath: path.join(base, 'bad') },
    { key: 'good@local', name: 'good', marketplace: 'local', installPath: base },
  ])
  mocks.manifest.mockImplementation(async (_root: string, name: string) => {
    if (name === 'bad') throw Object.assign(new Error('EACCES: synthetic'), { code: 'EACCES' })
    return { name, commands: { inline: { content: 'GOOD' } } }
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const snapshots = await buildPluginSnapshots(base)
  expect(Object.keys(snapshots)).toEqual(['good@local'])
  expect(snapshots['good@local']!.commands?.['inline.md']).toContain('GOOD')
})

it('does not discover or publish dependency skills and reads each owned entrypoint once', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-deps-'))
  roots.push(base)
  mocks.enabled.mockResolvedValue([{ key: 'p@local', name: 'p', marketplace: 'local', installPath: base }])
  mocks.manifest.mockResolvedValue({ name: 'p' })
  for (const name of ['mine', 'node_modules/other', 'mine/node_modules/another']) {
    fs.mkdirSync(path.join(base, 'skills', name), { recursive: true })
    fs.writeFileSync(path.join(base, 'skills', name, 'SKILL.md'), name)
  }
  const read = vi.spyOn(fs.promises, 'open')
  const list = vi.spyOn(fs.promises, 'readdir')
  const snapshot = (await buildPluginSnapshots(base))['p@local']!
  expect(Object.keys(snapshot.skills!)).toEqual(['mine/SKILL.md'])
  expect(list.mock.calls.filter(([dir]) => String(dir).includes('node_modules'))).toHaveLength(0)
  expect(read.mock.calls.filter(([file]) => String(file).endsWith('SKILL.md'))).toHaveLength(1)
})

it('keeps enabled plugin order when a later plugin finishes first', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-order-'))
  roots.push(base)
  const keys = ['z', 'a']
  for (const name of keys) {
    const folder = path.join(base, name, 'skills', name)
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'SKILL.md'), name)
    fs.writeFileSync(path.join(folder, 'ref.txt'), 'ref')
  }
  mocks.enabled.mockResolvedValue(keys.map(name => ({
    key: name + '@local', name, marketplace: 'local', installPath: path.join(base, name),
  })))
  let release!: () => void
  const second = new Promise<void>(resolve => { release = resolve })
  mocks.manifest.mockImplementation(async (_root: string, name: string) => {
    if (name === 'z') await second
    // Inline commands are materialized after this plugin's files have been collected.
    return { name, commands: { done: { get content() { release(); return 'READY' } } } }
  })
  const plugins = await buildPluginSnapshots(base, createResourceBudget(3, 1))
  expect(Object.keys(plugins)).toEqual(['z@local', 'a@local'])
  expect(plugins['z@local']!.skills['z/ref.txt']).toBe('ref')
  expect(plugins['a@local']!.skills['a/ref.txt']).toBeUndefined()
  expect(plugins['a@local']!.skills['a/SKILL.md']).toContain('a')
})
