import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { takeListed as takeFromSource, testHome } from './home.test-support'
import { withSourcesLock } from './lock'
import { listSource, stateOf } from './transfer'
import * as ledger from './ledger'

const { at, put, text, json, states, keys } = testHome()

/** Every file below a folder with its text. */
const snapshot = (folder: string): Record<string, string> => Object.fromEntries(
  fs.readdirSync(at(folder), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name)).map((file) => [file, fs.readFileSync(file, 'utf8')]))

it.each([
  ['same', 'a', 'a', undefined],
  ['new', 'a', undefined, undefined],
  ['both', 'a', 'b', undefined],
  ['removed', 'a', undefined, { theirs: 'a', ours: 'a' }],
  ['same', 'a', 'moved', { theirs: 'a', ours: 'moved' }],
  ['changed', 'b', 'a', { theirs: 'a', ours: 'a' }],
  ['kept', 'a', 'mine', { theirs: 'a', ours: 'a' }],
  ['both', 'b', 'mine', { theirs: 'a', ours: 'a' }],
] as const)('says %s for %s there and %s here', (state, theirs, ours, taken) => {
  expect(stateOf({ theirs, ours }, taken)).toBe(state)
})

it('keeps a confirmed copy when the final history write fails', async () => {
  put('.claude/skills/review/SKILL.md', 'Read it.')
  const write = ledger.changeLedger
  const history = vi.spyOn(ledger, 'changeLedger').mockImplementationOnce(write)
    .mockRejectedValueOnce(Object.assign(new Error('Disk full'), { code: 'ENOSPC' }))
  try {
    const result = await takeFromSource('claude', ['skill/review'])
    expect(text('.kbridge/skills/review/SKILL.md')).toBe('Read it.')
    expect(result).toMatchObject({ brought: ['skill/review'], failed: [], warning: expect.stringContaining('history') })
  } finally { history.mockRestore() }
})

it('lists what Claude Code has and brings nothing by itself', async () => {
  put('.claude/skills/review/SKILL.md', '---\ndescription: Reviews a change\n---\nRead it.')
  put('.claude/commands/git/undo.md', 'Undo the last commit.')
  put('.claude/agents/tester.md', '---\ndescription: Writes tests\n---')
  put('.claude/rules/style.md', 'Short lines.')
  put('.claude/CLAUDE.md', 'Answer in Russian.')
  const { items, unreadable } = await listSource('claude')
  expect(items.map(({ key, name, state, description }) => [key, name, state, description])).toEqual([
    ['skill/review', 'review', 'new', 'Reviews a change'],
    ['command/git/undo.md', 'git/undo', 'new', 'Undo the last commit.'],
    ['agent/tester.md', 'tester', 'new', 'Writes tests'],
    ['rule/style.md', 'style', 'new', 'Short lines.'],
    ['instructions/CLAUDE.md', 'CLAUDE.md', 'new', 'Answer in Russian.'],
  ])
  expect(unreadable).toEqual([])
  expect(fs.existsSync(at('.kbridge'))).toBe(false)
})

it('brings the chosen items only and leaves the folder of Claude Code as it was', async () => {
  put('.claude/skills/review/SKILL.md', 'Read it.')
  put('.claude/skills/review/scripts/run.sh', 'echo run')
  put('.claude/skills/other/SKILL.md', 'Other.')
  const before = snapshot('.claude')
  const seen: string[] = []
  expect(await takeFromSource('claude', ['skill/review'], ({ done, total, name }) => {
    const said = `${done}/${total} ${name}`
    // A slow disk is told of more than once, by how much of the item is there.
    if (seen.at(-1) !== said) seen.push(said)
  })).toEqual({ brought: ['skill/review'], failed: [] })
  expect(seen).toEqual(['0/1 review', '1/1 '])
  expect(text('.kbridge/skills/review/scripts/run.sh')).toBe('echo run')
  expect(await states()).toEqual({ 'skill review': 'same', 'skill other': 'new' })
  expect(snapshot('.claude')).toEqual(before)
  expect(fs.readdirSync(at('.kbridge')).sort()).toEqual(['credentials.json', 'incoming', 'skills', 'sources.json'])
  expect(fs.readdirSync(at('.kbridge/incoming'))).toEqual([])
})

it('follows a skill through changes on both sides and its removal', async () => {
  put('.claude/skills/review/SKILL.md', 'One.')
  put('.claude/skills/review/old.md', 'Old.')
  await takeFromSource('claude', ['skill/review'])
  put('.claude/skills/review/SKILL.md', 'Two.')
  fs.rmSync(at('.claude/skills/review/old.md'))
  expect(await states()).toEqual({ 'skill review': 'changed' })
  await takeFromSource('claude', ['skill/review'])
  expect(fs.readdirSync(at('.kbridge/skills/review'))).toEqual(['SKILL.md'])
  put('.kbridge/skills/review/SKILL.md', 'Mine.')
  expect(await states()).toEqual({ 'skill review': 'kept' })
  put('.claude/skills/review/SKILL.md', 'Three.')
  expect(await states()).toEqual({ 'skill review': 'both' })
  fs.rmSync(at('.kbridge/skills/review'), { recursive: true })
  expect(await states()).toEqual({ 'skill review': 'removed' })
  await takeFromSource('claude', ['skill/review'])
  expect(text('.kbridge/skills/review/SKILL.md')).toBe('Three.')
})

it('says by name what failed, keeps the rest and Bridge\'s own, and forgets the failure after a retry', async () => {
  put('.claude/skills/large/SKILL.md', 'There.')
  put('.claude/settings.json', { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } })
  put('.kbridge/skills/large/SKILL.md', 'Here.')
  const full = vi.spyOn(fs.promises, 'statfs').mockResolvedValue({ bavail: 1, bsize: 4096 } as fs.StatsFs)
  const { brought, failed } = await takeFromSource('claude', await keys())
  expect(brought).toHaveLength(1)
  expect(failed).toEqual([{ key: 'skill/large', name: 'large', error: 'Not enough disk space: 1 MB to copy, 1 MB free' }])
  expect(text('.kbridge/skills/large/SKILL.md')).toBe('Here.')
  expect((await listSource('claude')).items.find(({ key }) => key === 'skill/large')).toMatchObject({ state: 'both', error: failed[0]!.error })
  full.mockRestore()
  await takeFromSource('claude', ['skill/large'])
  expect((await listSource('claude')).items.find(({ key }) => key === 'skill/large')).not.toHaveProperty('error')
})

it('names an item that is no longer there', async () => {
  expect(await takeFromSource('claude', ['skill/gone'])).toEqual({
    brought: [], failed: [{ key: 'skill/gone', name: 'gone', error: 'It is no longer there.' }] })
})

it('reports a file it cannot read, without its text, and lists the others', async () => {
  put('.claude/settings.json', '{ "env": { "TOKEN": "hush" ')
  put('.claude/rules/style.md', 'Short lines.')
  const { items, unreadable } = await listSource('claude')
  expect(items.map(({ key }) => key)).toEqual(['rule/style.md'])
  expect(unreadable).toEqual([{ file: at('.claude/settings.json'), error: 'Expected a JSON object in settings.json' }])
})

it('names a folder it cannot read, and lists what is in the others', async () => {
  put('.claude/skills', 'a file where a folder belongs')
  put('.claude/commands/ship.md', 'Ship it.')
  put('.claude/rules/style.md', 'Short lines.')
  const { items, unreadable } = await listSource('claude')
  expect(items.map(({ key }) => key)).toEqual(['command/ship.md', 'rule/style.md'])
  expect(unreadable).toEqual([{ file: at('.claude/skills'), error: '~/.claude/skills is a file, a folder is needed.' }])
})

it('lets one transfer run at a time and takes the place of a holder that died', async () => {
  put('.claude/rules/a.md', 'A')
  const order: string[] = []
  let release = () => {}
  const first = withSourcesLock(async () => {
    order.push('first')
    await new Promise<void>((resolve) => { release = resolve })
    order.push('first done')
  })
  await vi.waitFor(() => expect(order).toEqual(['first']))
  const second = takeFromSource('claude', ['rule/a.md'], ({ done }) => order.push(`second ${done}`))
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(order).toEqual(['first'])
  release()
  await Promise.all([first, second])
  expect(order).toEqual(['first', 'first done', 'second 0', 'second 1'])
  put('.kbridge/sources.lock', 'dead')
  fs.utimesSync(at('.kbridge/sources.lock'), new Date(0), new Date(0))
  await withSourcesLock(async () => { order.push('third') })
  expect(order.at(-1)).toBe('third')
  expect(fs.existsSync(at('.kbridge/sources.lock'))).toBe(false)
})

it('leaves the lock of another that waited too and was first to remove the dead one', async () => {
  const lock = '.kbridge/sources.lock'
  put(lock, 'dead')
  fs.utimesSync(at(lock), new Date(0), new Date(0))
  const rename = fs.renameSync
  // Between the look at the time and the removal the other one gets its lock.
  const first = vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
    put(lock, 'other')
    rename(from, to)
  })
  let ran = false
  const mine = withSourcesLock(async () => { ran = true })
  await vi.waitFor(() => expect(first).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(ran).toBe(false)
  expect(text(lock)).toBe('other')
  fs.rmSync(at(lock))
  await mine
  expect(ran).toBe(true)
  expect(fs.readdirSync(at('.kbridge'))).toEqual([])
})

it('puts back the copy that a killed transfer had taken away, before it clears the rest', async () => {
  put('.claude/skills/review/SKILL.md', 'There.')
  put('.claude/rules/a.md', 'A')
  put('.kbridge/skills/review/SKILL.md', 'Mine.')
  const rename = fs.promises.rename
  // Simulate loss after moving the old tree aside. Neither the new tree nor
  // the rollback can reach the destination. Ledger writes are independent.
  const killed = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
    if (to === at('.kbridge/skills/review')) throw new Error('killed')
    await rename(from, to)
  })
  expect((await takeFromSource('claude', ['skill/review'])).failed).toHaveLength(1)
  killed.mockRestore()
  expect(fs.existsSync(at('.kbridge/skills/review'))).toBe(false)
  await takeFromSource('claude', ['rule/a.md'])
  expect(text('.kbridge/skills/review/SKILL.md')).toBe('Mine.')
  expect(fs.readdirSync(at('.kbridge/incoming'))).toEqual([])
})

it('keeps fingerprints only, made with a salt that lies elsewhere', async () => {
  put('.claude.json', { mcpServers: { docs: { command: 'docs', env: { KEY: 'hush' } } } })
  await takeFromSource('claude', ['connector/docs'])
  const kept = text('.kbridge/sources.json')
  expect(kept).not.toContain('hush')
  expect(json('.kbridge/credentials.json').sourcesSalt).toMatch(/^[0-9a-f]{32}$/)
  expect(kept).not.toContain(json('.kbridge/credentials.json').sourcesSalt)
})

it('tells how much of a large thing is there, and leaves nothing behind when a file of it cannot be read', async () => {
  for (let n = 0; n < 40; n++) put(`.claude/skills/review/part-${n}.txt`, 'x'.repeat(1000))
  let clock = 0
  const now = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 300))
  const parts: number[] = []
  await takeFromSource('claude', ['skill/review'], ({ part }) => { if (part) parts.push(part) })
  now.mockRestore()
  expect(parts.length).toBeGreaterThan(5)
  expect(parts).toEqual([...parts].sort((a, b) => a - b))
  expect(parts.at(-1)).toBe(1)

  put('.claude/skills/other/SKILL.md', 'Other.')
  for (let n = 0; n < 40; n++) put(`.claude/skills/other/part-${n}.txt`, 'x')
  const copy = vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (from) => {
    await new Promise(resolve => setTimeout(resolve, 1))
    if (String(from).endsWith('part-3.txt')) throw new Error('unreadable')
  })
  const { failed } = await takeFromSource('claude', ['skill/other'])
  copy.mockRestore()
  expect(failed).toEqual([{ key: 'skill/other', name: 'other', error: 'unreadable' }])
  expect(fs.readdirSync(at('.kbridge/incoming'))).toEqual([])
  expect(fs.existsSync(at('.kbridge/skills/other'))).toBe(false)
})

it('binds the choice to the source and local connector even under a stable key', async () => {
  const { takeFromSource: take } = await import('./transfer')
  const old = { command: 'sample-A' }
  put('.claude.json', { mcpServers: { calendar: old } })
  const { revisions } = await listSource('claude')
  const key = 'connector/calendar'
  put('.claude.json', { mcpServers: { calendar: { command: 'sample-B' } } })
  expect((await take('claude', [key], undefined, revisions)).review).toEqual([key])
  put('.claude.json', { mcpServers: { calendar: old } })
  put('.kbridge/mcp.json', { mcpServers: { calendar: { command: 'keep-local' } } })
  expect((await take('claude', [key], undefined, revisions)).review).toEqual([key])
  expect((await take('claude', [key])).brought).toEqual([])
  expect(json('.kbridge/mcp.json').mcpServers.calendar.command).toBe('keep-local')
})

it('rechecks the connector inside the write transaction', async () => {
  const { takeFromSource: take } = await import('./transfer')
  put('.claude.json', { mcpServers: { calendar: { command: 'sample' } } })
  const { revisions } = await listSource('claude')
  const result = await take('claude', ['connector/calendar'], ({ done }) => {
    if (!done) put('.kbridge/mcp.json', { mcpServers: { calendar: { command: 'keep-local' } } })
  }, revisions)
  expect(result.brought).toEqual([])
  expect(json('.kbridge/mcp.json').mcpServers.calendar.command).toBe('keep-local')
})
