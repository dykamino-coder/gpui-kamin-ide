import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scanAgents } from './agents'
import { scanOutputStyles } from './output-styles'
import { scanSkills } from './skills'

let root = ''
const project = () => path.join(root, 'project')

function put(relative: string, content: unknown): void {
  const file = path.join(root, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
}

/** One installed plugin, `kit@local`, with these files. */
function plugin(files: Record<string, unknown>): void {
  put('.kbridge/plugins/installed_plugins.json', {
    version: 2,
    plugins: { 'kit@local': [{ scope: 'user', installPath: path.join(root, 'kit') }] },
  })
  put('kit/.claude-plugin/plugin.json', { name: 'kit' })
  for (const [name, content] of Object.entries(files)) put(`kit/${name}`, content)
}

const skills = () =>
  scanSkills(project(), { projectClaudeDir: null, userDir: path.join(root, '.kbridge') }).then((rows) =>
    rows.map(({ name, description, source }) => ({ name, description, source })),
  )

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-components-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

it('lists the skill of a plugin that keeps its only one in its root, as a chat runs it', async () => {
  plugin({ 'SKILL.md': '---\nname: solo\ndescription: The only one\n---\nDo it' })
  expect(await skills()).toEqual([{ name: 'solo', description: 'The only one', source: 'plugin:kit' }])
})

it('takes the commands a manifest names in place of the default folder', async () => {
  plugin({
    '.claude-plugin/plugin.json': {
      name: 'kit',
      commands: [
        './extra',
        './single.md',
        '../outside.md',
        { inline: { content: 'Inline body', description: 'Stated' }, filed: { source: './single.md' }, empty: {} },
      ],
    },
    'commands/default.md': 'Not listed',
    'extra/deep/one.md': '# One',
    'single.md': '# Single',
  })
  put('outside.md', 'Outside the plugin')
  expect(await skills()).toEqual([
    { name: 'deep/one', description: 'One', source: 'plugin:kit' },
    { name: 'single', description: 'Single', source: 'plugin:kit' },
    { name: 'inline', description: 'Stated', source: 'plugin:kit' },
    { name: 'filed', description: 'Single', source: 'plugin:kit' },
  ])
})

it('reads every field of an agent and the agents a manifest names', async () => {
  plugin({
    '.claude-plugin/plugin.json': { name: 'kit', agents: ['./team', { scout: { source: './team/a.md', model: 'haiku' } }] },
    'team/a.md': '---\nname: first\nwhen_to_use: often\ntools: Read, Grep\neffort: 3\nmax-turns: 5\nbackground: yes\n---\n',
  })
  const file = path.join(root, 'kit', 'team', 'a.md')
  const row = { fileName: 'a.md', description: 'often', path: file, source: 'plugin:kit', tools: ['Read', 'Grep'] }
  const fields = { effort: 3, maxTurns: 5, background: true }
  expect(await scanAgents(null, [])).toStrictEqual([
    { ...row, ...fields, name: 'first', model: null },
    { ...row, ...fields, name: 'scout', model: 'haiku' },
  ])
})

it('leaves out the agents of a plugin that the project turned off, as the chat does', async () => {
  plugin({ 'agents/helper.md': 'Helps' })
  expect(await scanAgents(project(), [project()])).toHaveLength(1)
  put('project/.claude/settings.json', { enabledPlugins: { 'kit@local': false } })
  expect(await scanAgents(project(), [project()])).toEqual([])
})

it('lists output styles from the folder and from the manifest', async () => {
  plugin({ 'output-styles/calm.md': '---\ndescription: Quiet\n---\n' })
  expect((await scanOutputStyles()).map(({ name, description }) => [name, description])).toEqual([['calm', 'Quiet']])
  put('kit/.claude-plugin/plugin.json', {
    name: 'kit',
    outputStyles: ['./output-styles', { loud: { source: './output-styles/calm.md' }, plain: { description: 'Stated' } }],
  })
  expect((await scanOutputStyles()).map(({ name, description }) => [name, description])).toEqual([
    ['calm', 'Quiet'],
    ['loud', 'Quiet'],
    ['plain', 'Stated'],
  ])
})

it('reserves artwork discovery for settings, even with a logo for every command', async () => {
  plugin({ 'icon.svg': '<svg/>', 'skills/run/SKILL.md': 'Run', 'skills/run/icon.svg': '<svg/>' })
  const roots = { userDir: path.join(root, '.kbridge'), projectClaudeDir: null }
  const lookup = vi.spyOn(fs.promises, 'realpath')
  const rows = await scanSkills(null, roots)
  expect(rows).toHaveLength(1)
  expect(rows[0]).not.toHaveProperty('pluginIconKey')
  expect(rows[0]).not.toHaveProperty('iconKey')
  expect(lookup).not.toHaveBeenCalled()
  expect(await scanSkills(null, roots, 'settings')).toMatchObject([
    { name: 'run', pluginIconKey: expect.any(String), iconKey: expect.any(String) },
  ])
})
