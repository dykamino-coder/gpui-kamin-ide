import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { listPluginContents } from './content-list'
import { countPluginContents } from './content-scan'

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
  const sync = vi.spyOn(fs, 'readFileSync')
  const read = vi.spyOn(fs.promises, 'readFile')
  const reads = () => read.mock.calls.filter(([name]) => name === target).length
  const counts = await countPluginContents(root)
  expect(reads()).toBe(1)
  expect(counts).toMatchObject({ mcpServers: 1, hooks: 1, lspServers: 1 })
  fs.writeFileSync(target, JSON.stringify({ ...manifest, mcpServers: { fresh: {} } }))
  const preview = await listPluginContents(root)
  expect(reads()).toBe(2)
  expect(sync.mock.calls.some(([file]) => file === target)).toBe(false)
  expect(preview.mcpServers).toEqual(['fresh'])
  expect(preview.hooks).toEqual([{ event: 'PreToolUse', matcher: 'Read', type: 'command', summary: 'echo ok' }])
})

it('does not count what the dependencies of a plugin bring', async () => {
  for (const place of ['skills/own', 'skills/own/node_modules/dep']) {
    fs.mkdirSync(path.join(root, place), { recursive: true })
    fs.writeFileSync(path.join(root, place, 'SKILL.md'), 'Do')
  }
  expect(await countPluginContents(root)).toMatchObject({ skills: 1 })
})

it.each(['{', '{"hooks":{}}'])('continues from incomplete manifest %s to local declarations', async text => {
  fs.writeFileSync(path.join(root, '.claude-plugin/plugin.json'), text)
  fs.writeFileSync(path.join(root, 'hooks.json'), JSON.stringify({ hooks }))
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { extra: {} } }))
  expect(await countPluginContents(root)).toMatchObject({ hooks: 1, mcpServers: 1 })
  expect(await listPluginContents(root)).toMatchObject({ mcpServers: ['extra'], hooks: [{ event: 'PreToolUse' }] })
})

it('lists a skill without a description when its file cannot be read', async () => {
  fs.writeFileSync(path.join(root, 'SKILL.md'), '---\ndescription: x\n---\n')
  vi.spyOn(fs.promises, 'readFile').mockRejectedValue(new Error('read failed'))
  expect((await listPluginContents(root)).skills).toEqual([{ name: path.basename(root), description: undefined }])
})

it('describes a skill whose other field is not valid YAML', async () => {
  fs.writeFileSync(path.join(root, 'SKILL.md'), '---\ntags: *none\ndescription: "Closes #12: now"\n---\nBody')
  expect((await listPluginContents(root)).skills).toMatchObject([{ description: 'Closes #12: now' }])
})

it('lists as much as it counts: over fifty skills, places of the manifest, nested and flat files', async () => {
  const file = (name: string, text = '') => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), text)
  }
  for (let i = 0; i < 70; i++) file(`skills/group/s${i}/SKILL.md`, `---\ndescription: number ${i}\n---\n`)
  file('skills/flat.md')
  file('more/deploy.md', '---\ndescription: ships it\n---\n')
  file('agents/reviewer.md')
  file('plugin.json', JSON.stringify({ name: 'big', commands: ['./more', { inline: { content: 'x', description: 'in the manifest' } }] }))
  const { commands, agents, skills } = await listPluginContents(root)
  expect(await countPluginContents(root)).toMatchObject({ commands: commands.length, agents: agents.length, skills: skills.length })
  expect(skills).toHaveLength(71)
  expect(skills).toContainEqual({ name: 's69', description: 'number 69' })
  expect(commands).toEqual([{ name: 'deploy', description: 'ships it' }, { name: 'inline', description: 'in the manifest' }])
})
