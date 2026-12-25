// One plugin with a manifest for Claude and another for Codex, as published
// plugins have them: what is common counts once, what is for one program stays there.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { collectPluginHooks } from './hook-declarations'
import { mergePluginDeclarations } from './effective-manifest'
import { pluginManifestObject } from './manifest-file'
import { pluginSource } from './source'
import { countPluginContents, listPluginContents } from '../ipc/plugins/content-scan'
import { discoverPluginConfigs } from '../mcp/discovery'


const roots: string[] = []
function plugin(files: Record<string, unknown>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'two-manifests-'))
  roots.push(root)
  for (const [relative, value] of Object.entries(files)) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  }
  return root
}
beforeEach(() => vi.stubEnv('KBRIDGE_HOME', plugin({})))
afterEach(() => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }) })

const run = (command: string) => ({ type: 'command', command })
const group = (matcher: string, ...commands: string[]) => ({ matcher, hooks: commands.map(run) })
const hooksOf = (root: string) => collectPluginHooks(root, mergePluginDeclarations(root, 'both', null, pluginManifestObject(root) ?? null))
const both = (more: Record<string, unknown> = {}) => plugin({
  '.claude-plugin/plugin.json': { name: 'both', userConfig: { profile: { type: 'string' } }, mcpServers: {}, skills: ['./skills/'], commands: ['./commands/'] },
  '.codex-plugin/plugin.json': { name: 'both', skills: './skills/', mcpServers: './.mcp.json', hooks: './hooks/codex-hooks.json' },
  '.mcp.json': { mcpServers: { browser: { command: 'node' } } },
  'hooks/hooks.json': { hooks: { SessionStart: [group('.*', 'common', 'for claude')], Stop: [group('*', 'stop')] } },
  'hooks/codex-hooks.json': { hooks: { SessionStart: [group('.*', 'common', 'for codex')] } },
  'skills/one/SKILL.md': 'one', 'skills/deep/two/SKILL.md': 'two', 'commands/go.md': 'go',
  ...more,
})

it('keeps the hooks of each program for its engine and a common one for every engine', () => {
  expect(hooksOf(both())).toEqual({
    SessionStart: [
      group('.*', 'common'),
      { ...group('.*', 'for claude'), engines: ['claude', 'antigravity'] },
      { ...group('.*', 'for codex'), engines: ['codex'] },
    ],
    Stop: [{ ...group('*', 'stop'), engines: ['claude', 'antigravity'] }],
  })
})

it('gives Codex the default file unless its own manifest names hooks, and nothing for an empty list', () => {
  const claude = { name: 'both', hooks: './claude.json' }
  const files = { 'hooks/hooks.json': { hooks: { Stop: [group('*', 'default')] } }, 'claude.json': { Stop: [group('*', 'more')] } }
  const only = (engines: string[], command: string) => ({ ...group('*', command), engines })
  expect(hooksOf(plugin({ ...files, '.claude-plugin/plugin.json': claude, '.codex-plugin/plugin.json': { name: 'both' } })))
    .toEqual({ Stop: [group('*', 'default'), only(['claude', 'antigravity'], 'more')] })
  expect(hooksOf(plugin({ ...files, '.claude-plugin/plugin.json': claude, '.codex-plugin/plugin.json': { name: 'both', hooks: {} } })))
    .toEqual({ Stop: [only(['claude', 'antigravity'], 'default'), only(['claude', 'antigravity'], 'more')] })
  // One manifest: its hooks are for every engine.
  expect(hooksOf(plugin({ ...files, '.codex-plugin/plugin.json': claude }))).toEqual({ Stop: [group('*', 'default'), group('*', 'more')] })
})

it('reads the options of the manifest for Claude and counts every file once', () => {
  const root = both()
  expect(pluginManifestObject(root)?.userConfig).toEqual({ profile: { type: 'string' } })
  expect(countPluginContents(root)).toMatchObject({ skills: 2, commands: 1, mcpServers: 1, hooks: 4 })
  expect(listPluginContents(root).mcpServers).toEqual(['browser'])
})

it('takes skills from the manifest for Codex where the plugin has none for Claude', () => {
  const files = { '.codex-plugin/plugin.json': { name: 'both', skills: './codex/' }, 'codex/three/SKILL.md': 'three', '.claude-plugin/plugin.json': { name: 'both' } }
  expect(countPluginContents(plugin(files)).skills).toBe(1)
  expect(countPluginContents(plugin({ ...files, 'skills/three/SKILL.md': 'three' })).skills).toBe(1)
})

it('connects .mcp.json when the manifest names no servers, and a server of both manifests once', async () => {
  const servers = async (root: string) => (await discoverPluginConfigs([{ name: 'both', marketplace: 'local', key: 'both@local', installPath: root } as any]))
    .map(({ pluginServerName, command }) => [pluginServerName, command])
  expect(await servers(both())).toEqual([['browser', 'node']])
  expect(await servers(both({
    '.claude-plugin/plugin.json': { name: 'both', mcpServers: { browser: { command: 'claude' } } },
    '.codex-plugin/plugin.json': { name: 'both', mcpServers: { browser: { command: 'codex' }, tracker: { command: 'codex' } } },
  }))).toEqual([['browser', 'claude'], ['tracker', 'codex']])
})

it('takes a "local" source as a folder of the marketplace and nothing outside it', () => {
  const root = plugin({ 'plugins/a/SKILL.md': 'a' })
  const source = (value: string) => pluginSource({ name: 'a', source: { source: 'local', path: value } }, root)
  expect(source('./')).toEqual({ kind: 'local', dir: path.resolve(root) })
  expect(source('./plugins/a')).toEqual({ kind: 'local', dir: path.join(root, 'plugins', 'a') })
  for (const value of ['../', '', './missing', path.dirname(root)]) expect(source(value).kind).toBe('unavailable')
})
