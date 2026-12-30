import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { takeListed as takeFromSource, testHome } from './home.test-support'
import { claudeFolders } from './claude'
import { sourcePaths } from './moved-paths'
import { listSource } from './transfer'

const { at, put, json, states } = testHome()
const ledInto = (value: unknown) => sourcePaths(claudeFolders()).ledInto(value)
const movedPaths = <T>(value: T) => sourcePaths(claudeFolders()).moved(value)
const FILES = ['skills/guard/check.sh', 'skills/guard/my rules.json']

beforeEach(() => {
  for (const folder of ['.claude', '.kbridge']) for (const file of FILES) put(`${folder}/${file}`, 'x')
  put('.claude/hooks/log.js', '')
})

describe.each([
  ['the whole path', () => at('')],
  ['the whole path with slashes', () => at('').replaceAll('\\', '/')],
  ['~', () => `~${path.sep}`], ['$HOME', () => '$HOME/'], ['${HOME}', () => '${HOME}/'],
  ['%USERPROFILE%', () => '%USERPROFILE%\\'], ['$env:USERPROFILE', () => '$env:USERPROFILE\\'],
])('a path written with %s', (_name, written) => {
  const home = () => written().replace(/[\\/]*$/, (end) => end || path.sep)
  const sep = () => home().at(-1)
  const into = (folder: string, file: string) => `${home()}${folder}/${file}`.replaceAll('/', home().includes('\\') ? '\\' : '/')
  const [script, rules] = FILES as [string, string]

  it.each([
    ['in double quotes', (folder: string) => `node "${into(folder, script)}" --rules "${into(folder, rules)}"`],
    ['in single quotes', (folder: string) => `node '${into(folder, script)}' '${into(folder, rules)}'`],
    ['in escaped quotes', (folder: string) => `bash -c "node \\"${into(folder, script)}\\" && echo ok"`],
    ['as an item of a list', (folder: string) => [into(folder, script), into(folder, rules), '--fast']],
    ['after the name of an option', (folder: string) => [`--rules=${into(folder, rules)}`]],
    ['with a closing quote after the home', (folder: string) => `node "${home().slice(0, -1)}"${sep()}${into(folder, script).slice(home().length)} x`],
  ])('%s leads to the copy', (_place, value) => {
    expect(movedPaths(value('.claude'))).toEqual(value('.kbridge'))
    expect(ledInto(value('.claude'))).toEqual({ needs: ['skill/guard'] })
  })
})

it('leaves a path to anything that is not brought, and says that it leads back', () => {
  for (const text of ['node "$HOME/.claude/hooks/log.js"', 'cat ~/.claude/settings.json', 'ls ~/.claude', 'node ~/.claude/skills/guard/../../hooks/log.js',
    `run ${at('.claude/skills/guard/my rules.json')} --fast`]) {
    expect(movedPaths(text)).toBe(text)
    expect(ledInto(text)).toEqual({ needs: [], leadsBack: true })
  }
  for (const text of ['cat ~/.claude.json', 'cat /srv~/.claude/x', 'cat .claude/skills/guard/check.sh', 'echo ~/.claude-old/x']) {
    expect(movedPaths(text)).toBe(text)
    expect(ledInto(text)).toEqual({ needs: [] })
  }
})

it('writes the whole path where Bridge has its folder elsewhere, and only where a space does no harm', () => {
  vi.stubEnv('KBRIDGE_HOME', at('own place/bridge'))
  put('own place/bridge/skills/guard/check.sh', 'x')
  const own = at('own place/bridge').replaceAll('\\', '/')
  expect(movedPaths('node "$HOME/.claude/skills/guard/check.sh"')).toBe(`node "${own}/skills/guard/check.sh"`)
  expect(movedPaths('node "$HOME"/.claude/skills/guard/check.sh')).toBe(`node "${own}"/skills/guard/check.sh`)
  expect(movedPaths('node ~/.claude/skills/guard/check.sh')).toBe('node ~/.claude/skills/guard/check.sh')
})

it('leads a chosen hook and a chosen connector to the brought skill', async () => {
  put('.claude/settings.json', { hooks: { Stop: [{ hooks: [{ type: 'command', command: `node "${at('.claude/skills/guard/check.sh')}"` }] }] } })
  put('.claude.json', { mcpServers: { docs: { command: 'node', args: [at('.claude/skills/guard/my rules.json')], env: { LOG: '~/.claude/hooks/log.js' } } } })
  const { items } = await listSource('claude')
  expect(items.map(({ kind, needs, leadsBack }) => [kind, needs, leadsBack])).toEqual([
    ['skill', undefined, undefined], ['hook', ['skill/guard'], undefined], ['connector', ['skill/guard'], true]])
  await takeFromSource('claude', items.map(({ key }) => key))
  expect(json('.kbridge/settings.json').hooks.Stop[0].hooks[0].command).toBe(`node "${at('.kbridge/skills/guard/check.sh')}"`)
  expect(json('.kbridge/mcp.json').mcpServers.docs).toEqual({ command: 'node', args: [at('.kbridge/skills/guard/my rules.json')], env: { LOG: '~/.claude/hooks/log.js' } })
  expect(new Set(Object.values(await states()))).toEqual(new Set(['same']))
})

it('says that a file of a skill names the folder of Claude Code, and copies it as it is', async () => {
  put('.claude/skills/guard/check.sh', `cat "${at('.claude/skills/guard/my rules.json').replaceAll('\\', '\\\\')}"`)
  put('.claude/skills/plain/SKILL.md', 'Look into .claude/settings.json of the project.')
  put('.claude/commands/note.md', 'Read @~/.claude/notes.md first.')
  const { items } = await listSource('claude')
  expect(items.map(({ key, leadsBack }) => [key, leadsBack])).toEqual([['skill/guard', true], ['skill/plain', undefined], ['command/note.md', true]])
})

it('never redirects a hook to another local copy without choosing its dependency', async () => {
  put('.claude/skills/calendar/SKILL.md', 'new')
  put('.kbridge/skills/calendar/SKILL.md', 'different')
  put('.claude/settings.json', { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'read ~/.claude/skills/calendar/SKILL.md' }] }] } })
  const { items } = await listSource('claude')
  const hook = items.find(item => item.kind === 'hook')!
  expect(hook.description).toContain('.kbridge/skills/calendar')
  expect((await takeFromSource('claude', [hook.key])).review).toEqual([hook.key])
  expect((await takeFromSource('claude', items.map(item => item.key))).brought).toContain(hook.key)
})
