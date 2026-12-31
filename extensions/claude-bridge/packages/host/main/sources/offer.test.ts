import fs from 'node:fs'
import { expect, it, vi } from 'vitest'
import { userSettingsText } from '../hooks/user-hooks'
import { takeListed as takeFromSource, testHome } from './home.test-support'
import { giveUp, offerFrom, putOff } from './offer'
import { changeLedger, readLedger } from './ledger'
import { changeOwn } from '../own-files'
import { foundSources, listSource } from './transfer'

const { at, put, keys } = testHome()
const guard = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node guard.mjs' }] }] } }

it('waits for a ledger commit and applies a concurrent edit to its result', async () => {
  const rename = fs.promises.rename
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let writing = false
  vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
    if (to === at('.kbridge/sources.json')) { writing = true; await held }
    await rename(from, to)
  })
  let acknowledged = false
  const first = putOff('claude').then(() => { acknowledged = true })
  try {
    await vi.waitFor(() => expect(writing).toBe(true))
    await changeOwn('connectors', data => { data.mcpServers = {} })
    expect(acknowledged).toBe(false)
    expect(readLedger('claude').offered).toBe(false)
  } finally { release() }
  await Promise.all([first, changeLedger('claude', ledger => { ledger.fresh = true })])
  expect(readLedger('claude')).toMatchObject({ offered: true, fresh: true })
})

it('rejects failed imports without publishing changes or replacing unreadable hook settings', async () => {
  put('.kbridge/settings.json', '{')
  await expect(changeOwn('settings', data => { data.hooks = {} })).rejects.toThrow('mend or delete')
  expect(fs.readFileSync(at('.kbridge/settings.json'), 'utf8')).toBe('{')
  vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('disk full'))
  await expect(putOff('claude')).rejects.toThrow('disk full')
  expect(readLedger('claude').offered).toBe(false)
})

it('asks until the person has answered, and reads the folder of Claude Code no more after that', async () => {
  put('.claude/skills/review/SKILL.md', 'Read it.')
  put('.claude/skills/other/SKILL.md', 'Other.')
  const first = await offerFrom('claude')
  expect(first.left).toBe(2)
  expect(first.list?.items).toHaveLength(2)
  expect(fs.existsSync(at('.kbridge'))).toBe(false)
  await takeFromSource('claude', ['skill/review'])
  const read = vi.spyOn(fs, 'readFileSync')
  expect(await offerFrom('claude')).toEqual({ left: 0 })
  expect(read.mock.calls.filter(([file]) => String(file).includes('.claude'))).toEqual([])
})

it('knows a first install from an update, also at the next start', async () => {
  put('.claude/skills/review/SKILL.md', 'Read it.')
  expect(await offerFrom('claude')).not.toHaveProperty('fresh')
  expect(await offerFrom('claude', true)).toMatchObject({ left: 1, fresh: true })
  // The person left without an answer; by the next start there is a connection.
  expect(await offerFrom('claude', false)).toMatchObject({ left: 1, fresh: true })
  await putOff('claude')
  expect(await offerFrom('claude', false)).toEqual({ left: 1, fresh: true })
})

it('names only the programs that are on this computer', () => {
  expect(foundSources()).toEqual([])
  put('.claude/settings.json', {})
  expect(foundSources()).toEqual([{ id: 'claude', name: 'Claude Code', folder: '~/.claude' }])
})

it('remembers how much was put off until something is brought', async () => {
  put('.claude/skills/review/SKILL.md', 'Read it.')
  put('.claude/skills/other/SKILL.md', 'Other.')
  await putOff('claude')
  expect(await offerFrom('claude')).toEqual({ left: 2 })
  await takeFromSource('claude', ['skill/review'])
  expect(await offerFrom('claude')).toEqual({ left: 0 })
})

it('does not ask where there is nothing, and asks later about what could not be read', async () => {
  put('.claude/settings.json', '{"hooks":')
  expect(await offerFrom('claude')).toEqual({ left: 0 })
  put('.claude/settings.json', guard)
  expect((await offerFrom('claude')).left).toBe(1)
  put('.claude/settings.json', {})
  expect(await offerFrom('claude')).toEqual({ left: 0 })
  put('.claude/settings.json', guard)
  expect(await offerFrom('claude')).toEqual({ left: 0 })
})

it('stops the tools for a chosen hook that did not come, until it is given up', async () => {
  put('.claude/settings.json', guard)
  put('.kbridge/settings.json', { hooks: [] })
  const [hook] = await keys()
  expect((await takeFromSource('claude', [hook!])).failed).toHaveLength(1)
  put('.kbridge/settings.json', {})
  expect(userSettingsText()).toContain('The hook PreToolUse · Bash you chose is not in KBridge')
  // It is gone from the source: it still has a row, to be given up there.
  put('.claude/settings.json', {})
  expect((await listSource('claude')).items).toEqual([{ key: hook, kind: 'hook', name: 'PreToolUse · Bash', state: 'gone', error: expect.any(String) }])
  await giveUp('claude', [hook!])
  expect(userSettingsText()).toBeUndefined()
  expect((await listSource('claude')).items).toEqual([])
})
