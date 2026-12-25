import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeUserHooks, changeOwnHooks, copyHook, listUserHooks, setHookEnabled, userSettingsText } from './user-hooks'

let home: string
const put = (folder: string, value: unknown) => {
  const file = path.join(home, folder, 'settings.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const command = (name: string) => ({ type: 'command', command: name })
const group = (name: string, matcher?: string) => ({ ...(matcher ? { matcher } : {}), hooks: [command(name)] })
const claudeText = () => fs.readFileSync(path.join(home, '.claude/settings.json'), 'utf8')
const uploaded = () => JSON.parse(userSettingsText()!)
const idOf = (name: string) => listUserHooks().find(({ handler }) => handler.command === name)!.id

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-user-hooks-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

it('sends the hooks of both files, and one that is in both once', () => {
  expect(userSettingsText()).toBeUndefined()
  put('.claude', { permissions: { deny: ['Read(x)'] }, hooks: { Stop: [group('theirs'), group('shared')], PreToolUse: [group('guard', 'Bash')] } })
  put('.kbridge', { enabledPlugins: { 'a@b': true }, hooks: { Stop: [group('mine'), group('shared')] } })
  expect(uploaded()).toEqual({
    permissions: { deny: ['Read(x)'] },
    hooks: { Stop: [group('mine'), group('shared'), group('theirs')], PreToolUse: [group('guard', 'Bash')] },
  })
  expect(listUserHooks().map(({ handler, from }) => [handler.command, from])).toEqual(
    [['mine', 'bridge'], ['shared', 'bridge'], ['theirs', 'claude'], ['guard', 'claude']])
})

it('does not send a hook of Claude Code that is off, whatever the order of its fields', () => {
  put('.claude', { hooks: { Stop: [{ hooks: [command('theirs'), command('other')] }] } })
  setHookEnabled(idOf('theirs'), false)
  expect(uploaded().hooks).toEqual({ Stop: [{ hooks: [command('other')] }] })
  put('.claude', { hooks: { Stop: [{ hooks: [{ command: 'theirs', type: 'command' }] }] } })
  expect(userSettingsText()).toBeUndefined()
  const before = claudeText()
  expect(listUserHooks()).toMatchObject([{ from: 'claude', enabled: false }])
  setHookEnabled(idOf('theirs'), true)
  expect(uploaded().hooks.Stop).toHaveLength(1)
  expect(claudeText()).toBe(before)
})

it('edits a copy, and the original stays off', () => {
  put('.claude', { hooks: { Stop: [group('theirs', 'x')] } })
  const before = claudeText()
  copyHook(idOf('theirs'))
  expect(uploaded().hooks).toEqual({ Stop: [group('theirs', 'x')] })
  changeOwnHooks((hooks) => { hooks.Stop![0]!.hooks = [command('edited')] })
  expect(uploaded().hooks).toEqual({ Stop: [group('edited', 'x')] })
  expect(listUserHooks().map(({ handler, enabled }) => [handler.command, enabled])).toEqual([['edited', true], ['theirs', false]])
  expect(claudeText()).toBe(before)
})

it.each(['.claude', '.kbridge'])('keeps the other hooks and refuses to guess what a broken %s protects', (broken) => {
  put(broken === '.claude' ? '.kbridge' : '.claude', { hooks: { Stop: [group('kept')] } })
  put(broken, '{"hooks":')
  expect(activeUserHooks()).toMatchObject({ broken: [`~/${broken}/settings.json`] })
  expect(uploaded().hooks).toEqual({
    Stop: [group('kept')],
    PreToolUse: [{ hooks: [{ type: 'command', command: '', description: `Unreadable hook settings: ~/${broken}/settings.json` }] }],
  })
  expect(fs.readFileSync(path.join(home, broken, 'settings.json'), 'utf8')).toBe('{"hooks":')
})

it('passes on a declaration in the wrong form, which the server refuses to ignore', () => {
  put('.claude', { hooks: { PreToolUse: [{ matcher: 'Bash' }, null], Stop: 'oops' } })
  expect(uploaded().hooks).toEqual({ PreToolUse: [{ matcher: 'Bash' }, null], Stop: ['oops'] })
})

it('turns all hooks off as Claude Code does, unless Bridge says otherwise', () => {
  put('.claude', { disableAllHooks: true, hooks: { Stop: [group('theirs')] } })
  expect(uploaded().disableAllHooks).toBe(true)
  put('.kbridge', { disableAllHooks: false })
  expect(uploaded().disableAllHooks).toBeUndefined()
})
