import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { switchComponent, switchedOff } from '../components/switched-off'
import { changeUserHooks, userHooks, userSettingsText } from './user-hooks'

let home: string
const guard = { matcher: 'Bash', hooks: [{ type: 'command', command: 'guard' }] }
const own = (file: string) => path.join(home, '.kbridge', file)
const put = (file: string, text: unknown) => fs.writeFileSync(own(file), typeof text === 'string' ? text : JSON.stringify(text))
const sent = () => JSON.parse(userSettingsText() ?? '{}')
/** What the server refuses the tools for. */
const reasons = () => (sent().hooks?.PreToolUse ?? []).flatMap((group: { hooks?: { command: string; description?: string }[] }) =>
  (group.hooks ?? []).filter(({ command }) => !command).map(({ description }) => description))

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-user-hooks-'))
  fs.mkdirSync(path.join(home, '.kbridge'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

it('sends the hooks and the status line, and none of the other settings', () => {
  put('settings.json', { hooks: { PreToolUse: [guard] }, statusLine: { command: 'line' }, disableAllHooks: true,
    pluginConfigs: { 'a@b': { options: { key: 'private' } } }, env: { TOKEN: 'private' } })
  expect(sent()).toEqual({ hooks: { PreToolUse: [guard] }, statusLine: { command: 'line' }, disableAllHooks: true })
})

it('sends nothing without settings, and does not name hooks of Claude Code that were not chosen', () => {
  fs.mkdirSync(path.join(home, '.claude'))
  fs.writeFileSync(path.join(home, '.claude/settings.json'), JSON.stringify({ hooks: { PreToolUse: [guard] } }))
  expect(userSettingsText()).toBeUndefined()
})

it.each(['{"hooks":', '[]', '{"hooks":[]}'])('names a file whose hooks are unknown, and does not replace it: %s', async (text) => {
  put('settings.json', text)
  expect(userHooks().broken).toBe(true)
  expect(reasons()).toEqual([`Unreadable hook settings: ${own('settings.json')}`])
  await expect(changeUserHooks(() => {})).rejects.toThrow(/could not be read|mend or delete/)
  expect(fs.readFileSync(own('settings.json'), 'utf8')).toBe(text)
})

it('is not replaced by another change either, until the person mends the file', async () => {
  put('settings.json', '{"hooks":')
  await expect(switchComponent('skill/a', false)).rejects.toThrow('mend or delete')
  expect(fs.readdirSync(own(''))).toEqual(['settings.json'])
  expect(reasons()).toHaveLength(1)
  put('settings.json', {})
  await switchComponent('skill/a', false)
  expect(reasons()).toEqual([])
})

it('names a chosen hook that was not brought, beside the hooks that work', () => {
  put('settings.json', { hooks: { PreToolUse: [guard] } })
  put('sources.json', { version: 1, claude: { taken: {}, failed: {
    'hook/1f': { name: 'PreToolUse · Bash', error: 'The disk is full.' }, 'skill/y': { name: 'y', error: 'other' } } } })
  expect(sent().hooks.PreToolUse[0]).toEqual(guard)
  expect(reasons()).toEqual(['The hook PreToolUse · Bash you chose is not in KBridge: The disk is full. Bring it again or give it up in Customize → Sources.'])
})

it('keeps the other settings when the hooks change', async () => {
  put('settings.json', { statusLine: 'x' })
  await changeUserHooks((hooks) => { hooks.PreToolUse = [guard] })
  expect(JSON.parse(fs.readFileSync(own('settings.json'), 'utf8'))).toEqual({ statusLine: 'x', hooks: { PreToolUse: [guard] } })
})

it('serializes hook and component edits and only publishes committed settings', async () => {
  const rename = fs.promises.rename
  let release!: () => void, start!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const entered = new Promise<void>(resolve => { start = resolve })
  vi.spyOn(fs.promises, 'rename').mockImplementationOnce(async (...paths) => {
    start()
    await held
    return rename(...paths)
  })
  let saved = false
  const hooks = changeUserHooks(h => { h.PreToolUse = [guard] }).then(() => { saved = true })
  const toggle = switchComponent('skill/a', false)
  try {
    await entered
    expect(saved).toBe(false)
    expect(sent()).toEqual({})
    expect(switchedOff().size).toBe(0)
  } finally { release() }
  await Promise.all([hooks, toggle])
  expect(sent().hooks.PreToolUse).toEqual([guard])
  expect(switchedOff().has('skill/a')).toBe(true)
  vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('disk full'))
  await expect(changeUserHooks(h => { delete h.PreToolUse })).rejects.toThrow('disk full')
  expect(sent().hooks.PreToolUse).toEqual([guard])
})
