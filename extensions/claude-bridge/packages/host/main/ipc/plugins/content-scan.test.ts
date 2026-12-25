import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { countPluginContents, listPluginContents } from './content-scan'

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-'))
  fs.mkdirSync(path.join(root, '.claude-plugin'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

const hooks = { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'echo ok' }] }] }
const manifest = { mcpServers: { example: {} }, hooks, lspServers: { ts: {} } }

it.each(['plugin.json', '.claude-plugin/plugin.json'])('reads %s once per operation and refreshes on next scan', async file => {
  const target = path.join(root, file)
  fs.writeFileSync(target, JSON.stringify(manifest))
  const read = vi.spyOn(fs, 'readFileSync')
  const reads = () => read.mock.calls.filter(([name]) => name === target).length
  const counts = await countPluginContents(root)
  expect(reads()).toBe(1)
  expect(counts).toMatchObject({ mcpServers: 1, hooks: 1, lspServers: 1 })
  fs.writeFileSync(target, JSON.stringify({ ...manifest, mcpServers: { fresh: {} } }))
  const preview = listPluginContents(root)
  expect(reads()).toBe(2)
  expect(preview.mcpServers).toEqual(['fresh'])
  expect(preview.hooks).toEqual([{ event: 'PreToolUse', matcher: 'Read', type: 'command', summary: 'echo ok' }])
})

it.each(['{', '{"hooks":{}}'])('continues from incomplete manifest %s to local declarations', async text => {
  fs.writeFileSync(path.join(root, '.claude-plugin/plugin.json'), text)
  fs.writeFileSync(path.join(root, 'hooks.json'), JSON.stringify({ hooks }))
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { extra: {} } }))
  expect(await countPluginContents(root)).toMatchObject({ hooks: 1, mcpServers: 1 })
  expect(listPluginContents(root)).toMatchObject({ mcpServers: ['extra'], hooks: [{ event: 'PreToolUse' }] })
})

it('closes a markdown file when its description cannot be read', () => {
  fs.writeFileSync(path.join(root, 'SKILL.md'), 'test')
  const close = vi.spyOn(fs, 'closeSync')
  vi.spyOn(fs, 'readSync').mockImplementationOnce(() => { throw new Error('read failed') })
  expect(listPluginContents(root).skills).toHaveLength(1)
  expect(close).toHaveBeenCalledTimes(1)
})

it('describes a skill whose other field is not valid YAML', () => {
  fs.writeFileSync(path.join(root, 'SKILL.md'), '---\ntags: *none\ndescription: "Closes #12: now"\n---\nBody')
  expect(listPluginContents(root).skills).toMatchObject([{ description: 'Closes #12: now' }])
})
