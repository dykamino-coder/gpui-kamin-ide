import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeMarketplace } from './remove'

const fixture = vi.hoisted(() => ({ home: '' }))
vi.mock('os', async original => {
  const actual = await original<typeof import('node:os')>()
  return { ...actual, default: { ...actual, homedir: () => fixture.home } }
})

let root = ''
const plugins = () => path.join(root, '.claude', 'plugins')
const own = (...parts: string[]) => path.join(root, '.kbridge', 'plugins', ...parts)
const known = () => JSON.parse(fs.readFileSync(path.join(plugins(), 'known_marketplaces.json'), 'utf8')) as Record<string, unknown>

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'marketplace-remove-'))
  fixture.home = root
  fs.mkdirSync(plugins(), { recursive: true })
  fs.mkdirSync(own(), { recursive: true })
})
afterEach(() => {
  const resolved = path.resolve(root)
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('marketplace-remove-')) throw new Error('Unexpected fixture cleanup path')
  fs.rmSync(resolved, { recursive: true, force: true })
})

describe('removeMarketplace', () => {
  it('forgets a directory marketplace without deleting the user folder', () => {
    const folder = path.join(root, 'my-market')
    fs.mkdirSync(path.join(folder, '.claude-plugin'), { recursive: true })
    fs.writeFileSync(path.join(folder, '.claude-plugin', 'marketplace.json'), '{}')
    const installPath = own('cache', 'local', 'demo', '1.0.0')
    fs.mkdirSync(installPath, { recursive: true })
    fs.writeFileSync(path.join(plugins(), 'known_marketplaces.json'), JSON.stringify({ local: { source: { source: 'directory', path: folder }, installLocation: folder } }))
    fs.writeFileSync(own('installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'demo@local': [{ installPath }], 'other@else': [{ installPath: root }] } }))

    removeMarketplace('local')

    expect(known()).toEqual({})
    expect(fs.existsSync(path.join(folder, '.claude-plugin', 'marketplace.json'))).toBe(true)
    expect(fs.existsSync(installPath)).toBe(false)
    expect(Object.keys(JSON.parse(fs.readFileSync(own('installed_plugins.json'), 'utf8')).plugins)).toEqual(['other@else'])
  })

  it('never removes external or shared plugin checkouts from imported metadata', () => {
    const checkout = path.join(root, 'checkout')
    const shared = own('cache', 'remote', 'shared', '1')
    fs.mkdirSync(checkout)
    fs.mkdirSync(shared, { recursive: true })
    fs.writeFileSync(path.join(plugins(), 'known_marketplaces.json'), JSON.stringify({
      remote: { source: { source: 'git' }, installLocation: checkout },
    }))
    fs.writeFileSync(own('installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
      'demo@remote': [{ installPath: checkout }], 'shared@remote': [{ installPath: shared }], 'live@other': [{ installPath: shared }],
    } }))
    removeMarketplace('remote')
    expect(fs.existsSync(checkout)).toBe(true)
    expect(fs.existsSync(shared)).toBe(true)
    expect(known()).toEqual({})
  })

  it('keeps the registration when installed metadata is unreadable', () => {
    fs.writeFileSync(path.join(plugins(), 'known_marketplaces.json'), JSON.stringify({
      local: { source: { source: 'directory' }, installLocation: root },
    }))
    fs.writeFileSync(own('installed_plugins.json'), JSON.stringify({ plugins: [] }))
    expect(() => removeMarketplace('local')).toThrow()
    expect(known()).toHaveProperty('local')
  })

  it('leaves a plugin of Claude Code, off when Bridge had a copy of it', () => {
    fs.writeFileSync(path.join(plugins(), 'known_marketplaces.json'), JSON.stringify({ shop: { source: { source: 'directory' }, installLocation: root } }))
    const theirs = JSON.stringify({ version: 2, plugins: { 'a@shop': [{ installPath: root }], 'b@shop': [{ installPath: root }] } })
    fs.writeFileSync(path.join(plugins(), 'installed_plugins.json'), theirs)
    fs.writeFileSync(own('installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'a@shop': [{ installPath: own('cache', 'shop', 'a', '1') }] } }))
    removeMarketplace('shop')
    expect(fs.readFileSync(path.join(plugins(), 'installed_plugins.json'), 'utf8')).toBe(theirs)
    expect(JSON.parse(fs.readFileSync(own('installed_plugins.json'), 'utf8')).plugins).toEqual({})
    expect(JSON.parse(fs.readFileSync(path.join(root, '.kbridge', 'settings.json'), 'utf8')).enabledPlugins).toEqual({ 'a@shop': false })
  })

  it('deletes the clone of a git marketplace', () => {
    const clone = path.join(plugins(), 'marketplaces', 'remote')
    fs.mkdirSync(clone, { recursive: true })
    fs.writeFileSync(path.join(plugins(), 'known_marketplaces.json'), JSON.stringify({ remote: { source: { source: 'git', url: 'https://example.invalid/m.git' }, installLocation: clone } }))

    removeMarketplace('remote')

    expect(known()).toEqual({})
    expect(fs.existsSync(clone)).toBe(false)
  })
})
