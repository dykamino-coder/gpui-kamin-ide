// A fresh profile, local fixtures and a fake HTTP response. No network.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { initBridgeState } from '../bridge-state'
import { imageUrl, iconLimit } from './image'
import { catalogIcon, pluginIcon, serverIcon, skillIcon } from './registry'

const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle r="20"/></svg>')
const url = 'data:image/svg+xml;base64,' + svg.toString('base64')
const config = { id: 'test', name: 'map', type: 'http' as const, enabled: true, url: 'https://example.test/mcp' }
const offered = { src: 'https://example.test/map.svg', mimeType: 'image/svg+xml' }
let root: string, plugin: string
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'catalog-icons-'))
  plugin = path.join(root, 'plugin')
  await mkdir(plugin)
  initBridgeState(root)
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

it('only resolves registered keys, preferring the named file and keeping skill art separate', async () => {
  const file = path.join(plugin, 'brand.svg')
  const key = pluginIcon(plugin, './brand.svg')!
  expect(await catalogIcon(file)).toBeNull()
  expect(await catalogIcon(key)).toBeNull()
  await writeFile(file, svg)
  expect(await catalogIcon(key)).toBe(url)
  const skill = path.join(plugin, 'skills/one')
  await mkdir(path.join(skill, 'assets'), { recursive: true })
  const own = skillIcon(path.join(skill, 'SKILL.md'), plugin)
  expect(await catalogIcon(own)).toBeNull()
  await writeFile(path.join(skill, 'assets/logo.svg'), svg)
  expect(await catalogIcon(own)).toBe(url)
  expect(fetch).not.toHaveBeenCalled()
})

it('does not follow an absolute path, traversal or a directory link out of the plugin', async () => {
  const file = path.join(root, 'outside.svg')
  await writeFile(file, svg)
  await symlink(root, path.join(plugin, 'link'), 'junction')
  for (const candidate of [file, '../outside.svg', '..\\outside.svg', 'link/outside.svg']) {
    expect(await catalogIcon(pluginIcon(plugin, candidate)!)).toBeNull()
  }
  expect(await catalogIcon(skillIcon(path.join(root, 'SKILL.md'), plugin))).toBeNull()
})

it('rejects active content, oversized images, animations and wrong types', () => {
  for (const text of ['<script/>', '<foreignObject/>', '<animate/>', '<image href="https://example.test"/>', '<g onload="x"/>']) {
    expect(imageUrl(Buffer.from('<svg>' + text + '</svg>'))).toBeNull()
  }
  expect(imageUrl(svg, 'image/png')).toBeNull()
  expect(imageUrl(Buffer.alloc(iconLimit + 1))).toBeNull()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8ZkAAAAASUVORK5CYII=', 'base64')
  expect(imageUrl(png)).toMatch(/^data:image\/png;/)
  expect(imageUrl(Buffer.concat([png, Buffer.from('acTL')]))).toBeNull()
  png.writeUInt32BE(8192, 16)
  expect(imageUrl(png)).toBeNull()
})

it('accepts an inline server logo and never treats a page argument as a URL', async () => {
  expect(await catalogIcon(offered.src)).toBeNull()
  expect(await catalogIcon(serverIcon(config, [{ src: url }]))).toBe(url)
  expect(fetch).not.toHaveBeenCalled()
})

it('permits only anonymous same-origin HTTPS and keeps one copy across rediscovery and offline starts', async () => {
  for (const src of ['file:///tmp/icon', 'http://example.test/a', 'https://other.test/a', 'https://x@example.test/a']) {
    expect(await catalogIcon(serverIcon(config, [{ src }]))).toBeNull()
  }
  const key = serverIcon(config, [offered])
  expect(fetch).not.toHaveBeenCalled()
  vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(svg), { headers: { 'Content-Type': offered.mimeType } }))
  expect(await Promise.all([catalogIcon(key), catalogIcon(key)])).toEqual([url, url])
  expect(fetch).toHaveBeenCalledWith(offered.src, { credentials: 'omit', redirect: 'error', signal: expect.anything() })
  expect(await catalogIcon(serverIcon({ ...config, id: 'fresh' }))).toBe(url)
  expect(await catalogIcon(key)).toBe(url)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('limits the bytes actually streamed, even with no announced length', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(iconLimit + 1)))
  expect(await catalogIcon(serverIcon(config, [offered]))).toBeNull()
  expect(await catalogIcon(serverIcon(config))).toBeNull()
})
