import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_PLUGIN_SCHEMAS } from '@kamin/bridge-contracts/plugin-manifest'
import { findMarketplaceFile, findPluginManifest, hasPluginManifest, pluginManifestObject } from './manifest-file'
import { readEffectivePluginManifestSync } from './effective-manifest'
import { pluginMetadata } from '../ipc/plugins/plugin-metadata'

const roots: string[] = []
function plugin(files: Record<string, unknown>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-format-'))
  roots.push(root)
  for (const [relative, value] of Object.entries(files)) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  }
  return root
}
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }) })

describe('plugin manifest formats', () => {
  it('reads a Codex-only plugin with its own MCP servers and hooks', () => {
    const root = plugin({
      '.codex-plugin/plugin.json': { name: 'codex-only', version: '1.2.0', mcpServers: { tracker: { command: 'node', args: ['./server.mjs'] } } },
      'hooks/hooks.json': { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node ./guard.mjs' }] }] } },
    })
    expect(findPluginManifest(root)).toMatchObject({ format: 'codex', path: '.codex-plugin/plugin.json' })
    expect(hasPluginManifest(root)).toBe(true)
    const meta = pluginMetadata(root)
    expect(meta.manifest?.name).toBe('codex-only')
    expect(meta.servers).toEqual(['tracker'])
    expect(Object.keys(meta.hooks ?? {})).toEqual(['PreToolUse'])
    expect(readEffectivePluginManifestSync(root, 'codex-only', 'local').version).toBe('1.2.0')
  })

  it('loads in Codex order: Agent Plugins root, .codex-plugin, .claude-plugin, .cursor-plugin', () => {
    const both = plugin({
      '.claude-plugin/plugin.json': { name: 'from-claude' },
      '.codex-plugin/plugin.json': { name: 'from-codex' },
    })
    expect(pluginManifestObject(both)?.name).toBe('from-codex')
    const agent = plugin({
      'plugin.json': { $schema: AGENT_PLUGIN_SCHEMAS[0], name: 'agent-plugin', version: '0.1.0' },
      '.claude-plugin/plugin.json': { name: 'from-claude' },
    })
    expect(findPluginManifest(agent)).toMatchObject({ format: 'agent-plugins', manifest: { name: 'agent-plugin' } })
    expect(findPluginManifest(plugin({ '.cursor-plugin/plugin.json': { name: 'c' } }))?.format).toBe('cursor')
  })

  it("skips a root plugin.json that is not an Agent Plugins manifest (an npm package's)", () => {
    const root = plugin({ 'plugin.json': { name: 'npm-package' }, '.claude-plugin/plugin.json': { name: 'real' } })
    expect(findPluginManifest(root)).toMatchObject({ format: 'claude', manifest: { name: 'real' } })
    expect(findPluginManifest(plugin({ 'plugin.json': { name: 'npm-package' } }))).toBeUndefined()
  })

  it('shows an unsupported Agent Plugins schema instead of loading it', () => {
    const root = plugin({ 'plugin.json': { $schema: 'https://agent-plugins.org/schemas/9.0.0/plugin.schema.json', name: 'future' } })
    expect(findPluginManifest(root)?.error).toMatch(/unsupported Agent Plugins schema/)
    expect(pluginManifestObject(root)).toBeUndefined()
  })

  it('finds an OpenAI marketplace catalogue', () => {
    const root = plugin({ '.agents/plugins/marketplace.json': { name: 'm', plugins: [] }, '.claude-plugin/marketplace.json': { name: 'c', plugins: [] } })
    expect(findMarketplaceFile(root)).toBe(path.join(root, '.agents/plugins/marketplace.json'))
    expect(findMarketplaceFile(plugin({}))).toBeUndefined()
  })
})
