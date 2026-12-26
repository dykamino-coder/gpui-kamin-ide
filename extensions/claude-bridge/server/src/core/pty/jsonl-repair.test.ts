import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repairJsonlTail } from './jsonl-repair'
import { readRange } from './jsonl-lines'

vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn() }))
vi.mock('./jsonl-lines', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./jsonl-lines')>()
  return { ...actual, readRange: vi.fn(actual.readRange) }
})

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const line = (o: unknown): string => JSON.stringify(o) + '\n'
const user = (uuid: string, parentUuid: string | null): string =>
  line({ type: 'user', uuid, parentUuid, message: { role: 'user', content: 'hi' } })
const done = (uuid: string, parentUuid: string | null, id = `msg_${uuid}`): string =>
  line({ type: 'assistant', uuid, parentUuid, message: { id, model: 'm', stop_reason: 'end_turn', content: [] } })
const interrupted = (uuid: string, parentUuid: string | null): string =>
  line({ type: 'assistant', uuid, parentUuid, message: { id: `msg_${uuid}`, model: 'm', stop_reason: null } })
const synthetic = (uuid: string, parentUuid: string | null): string =>
  line({
    type: 'assistant',
    uuid,
    parentUuid,
    message: { id: '0b7f3f5e-1111-4222-8333-444455556666', model: '<synthetic>', stop_reason: 'stop_sequence' },
  })

function setup(content: string): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'jsonl-repair-'))
  dirs.push(dir)
  const file = join(dir, 'c.jsonl')
  writeFileSync(file, content)
  return { dir, file }
}

/** A large, healthy prefix: the repair must never need to read it. */
function prefix(records: number): string {
  let s = ''
  let parent: string | null = null
  for (let i = 0; i < records; i++) {
    const u = `p${i}`
    s += i % 2 ? done(u, parent) : user(u, parent)
    parent = u
  }
  return s
}

describe('repairJsonlTail', () => {
  it('leaves a healthy transcript untouched and writes nothing', async () => {
    const { dir, file } = setup(prefix(50))
    const before = readFileSync(file)
    const stats = await repairJsonlTail(file)
    expect(stats.repaired).toBe(false)
    expect(readFileSync(file)).toEqual(before)
    expect(readdirSync(dir)).toEqual(['c.jsonl'])
  })

  it('drops a torn last line without touching the prefix', async () => {
    const head = prefix(2000)
    const { dir, file } = setup(head + '{"type":"user","uuid":"torn","parentUuid":"p1999","mess')
    const stats = await repairJsonlTail(file)
    expect(stats).toMatchObject({ repaired: true, droppedUnparseable: 1 })
    expect(readFileSync(file, 'utf8')).toBe(head)
    // Backup holds exactly the replaced bytes, not a copy of the whole file.
    const bak = readdirSync(dir).find((f) => f.includes('.bak-'))!
    expect(readFileSync(join(dir, bak), 'utf8')).toContain('"uuid":"torn"')
    expect(statSync(join(dir, bak)).size).toBeLessThan(200)
  })

  it('drops synthetic placeholders and re-parents their children to the kept chain', async () => {
    const head = prefix(10) // ends with p9 (completed assistant)
    const { file } = setup(head + user('u1', 'p9') + synthetic('s1', 'u1') + user('u2', 's1') + done('a2', 'u2'))
    const stats = await repairJsonlTail(file)
    expect(stats).toMatchObject({ repaired: true, droppedSynthetic: 1, relinkedParents: 1 })
    const rows = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(rows.some((r) => r.uuid === 's1')).toBe(false)
    expect(rows.find((r) => r.uuid === 'u2').parentUuid).toBe('u1')
    expect(readFileSync(file, 'utf8').startsWith(head)).toBe(true)
  })

  it('keeps answers whose id the API would refuse, under one valid id per answer', async () => {
    const { file } = setup(
      prefix(10) + user('u1', 'p9') + done('a1', 'u1', 'gen-7') + done('a2', 'a1', 'gen-7') + user('u2', 'a2'),
    )
    expect(await repairJsonlTail(file)).toMatchObject({ repaired: true, droppedSynthetic: 0, droppedUnfinished: 0 })
    const rows = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(rows.map((r) => r.uuid).slice(-4)).toEqual(['u1', 'a1', 'a2', 'u2'])
    expect(rows.at(-3).message.id).toMatch(/^msg_/)
    expect(rows.at(-2).message.id).toBe(rows.at(-3).message.id)
    expect((await repairJsonlTail(file)).repaired).toBe(false)
  })

  it.each(['codex', 'antigravity'])('never rewrites a log that holds %s answers', async (engine) => {
    const answer = line({
      type: 'assistant',
      engine,
      uuid: 'x',
      parentUuid: 'p9',
      message: { id: 'exec-1', model: 'm', content: [] },
    })
    const { dir, file } = setup(prefix(10) + answer + synthetic('s1', 'x') + user('u2', 's1') + '{"type":"us')
    const before = readFileSync(file)
    expect((await repairJsonlTail(file)).repaired).toBe(false)
    expect(readFileSync(file)).toEqual(before)
    expect(readdirSync(dir)).toEqual(['c.jsonl'])
  })

  it('drops an unfinished answer and keeps what the person wrote around it', async () => {
    const head = prefix(10) + user('u1', 'p9')
    const { file } = setup(head + interrupted('a1', 'u1') + user('u2', 'a1'))
    const stats = await repairJsonlTail(file)
    expect(stats).toMatchObject({ repaired: true, droppedUnfinished: 1, relinkedParents: 1 })
    expect(readFileSync(file, 'utf8')).toBe(head + user('u2', 'u1'))
    expect((await repairJsonlTail(file)).repaired).toBe(false)
  })

  it('drops the tool results of an unfinished answer and keeps those of a finished one', async () => {
    const answer = (uuid: string, parentUuid: string, call: string, stop_reason: string | null): string =>
      line({
        type: 'assistant',
        uuid,
        parentUuid,
        message: {
          id: `msg_${uuid}`,
          model: 'm',
          stop_reason,
          content: [{ type: 'tool_use', id: call, name: 'Read' }],
        },
      })
    const result = (uuid: string, parentUuid: string, call: string): string =>
      line({
        type: 'user',
        uuid,
        parentUuid,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: 'ok' }] },
      })
    const head = prefix(10) + user('u1', 'p9') + answer('a1', 'u1', 'c1', 'tool_use') + result('r1', 'a1', 'c1')
    const { file } = setup(head + answer('a2', 'r1', 'c2', null) + result('r2', 'a2', 'c2') + user('u2', 'r2'))
    expect(await repairJsonlTail(file)).toMatchObject({ droppedUnfinished: 2 })
    expect(readFileSync(file, 'utf8')).toBe(head + user('u2', 'r1'))
  })

  it('preserves the CLI-marked aborted response on every return without inventing a stop reason', async () => {
    const { file } = setup(prefix(10))
    for (let cycle = 0; cycle < 8; cycle++) {
      const uuid = `partial-${cycle}`
      const partial = {
        ...JSON.parse(interrupted(uuid, `user-${cycle}`)),
        isAbortedMidStream: true,
        message: {
          id: `msg_${uuid}`,
          model: 'claude-sonnet-4-6',
          stop_reason: null,
          content: [{ type: 'text', text: `Shown response ${cycle}: ${'x'.repeat(4430)}` }],
        },
      }
      const before = readFileSync(file, 'utf8') + user(`user-${cycle}`, `partial-${cycle - 1}`) + line(partial)
      writeFileSync(file, before)
      expect((await repairJsonlTail(file)).repaired).toBe(false)
      expect((await repairJsonlTail(file)).repaired).toBe(false)
      expect(readFileSync(file, 'utf8')).toBe(before)
    }
  })

  it('does not let an aborted flag bless a synthetic response', async () => {
    const head = prefix(10)
    const fake = { ...JSON.parse(synthetic('fake', 'u1')), isAbortedMidStream: true }
    const { file } = setup(head + line(fake))
    expect((await repairJsonlTail(file)).droppedSynthetic).toBe(1)
    expect(readFileSync(file, 'utf8')).toBe(head)
  })

  it('keeps a compaction checkpoint and the message after it', async () => {
    const head = prefix(10)
    const boundary = line({ type: 'system', subtype: 'compact_boundary', uuid: 'b', parentUuid: null })
    const { file } = setup(head + boundary + user('u1', 'b') + interrupted('a1', 'u1'))
    const stats = await repairJsonlTail(file)
    expect(stats.droppedUnfinished).toBe(1)
    expect(readFileSync(file, 'utf8')).toBe(head + boundary + user('u1', 'b'))
  })

  it('grows the window when the last finished answer is older than it', async () => {
    const head = prefix(10)
    // A 300 KiB broken tail: no completed assistant inside a 64 KiB window.
    const long = (parent: string): string => {
      let s = ''
      for (let i = 0; i < 300; i++) s += user(`x${i}`, parent).replace('"hi"', JSON.stringify('y'.repeat(1000)))
      return s
    }
    const { file } = setup(head + user('u1', 'p9') + interrupted('a1', 'u1') + long('a1'))
    const stats = await repairJsonlTail(file, { windowBytes: 64 * 1024, maxWindowBytes: 4 * 1024 * 1024 })
    expect(stats.repaired).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(head + user('u1', 'p9') + long('u1'))
  })

  it('reads a bounded window of a large transcript, not the whole file', async () => {
    const head = prefix(40_000) // several MiB
    const { file } = setup(head + '{"torn":')
    const read = vi.mocked(readRange)
    read.mockClear()
    const stats = await repairJsonlTail(file, { windowBytes: 256 * 1024 })
    expect(stats.droppedUnparseable).toBe(1)
    expect(readFileSync(file, 'utf8')).toBe(head)
    const bytesRead = read.mock.calls.reduce((n, [, a, b]) => n + (b - a), 0)
    expect(statSync(file).size).toBeGreaterThan(4 * 1024 * 1024)
    expect(bytesRead).toBeLessThanOrEqual(256 * 1024)
  })

  it('still drops a torn line when no anchor fits the largest window', async () => {
    let body = user('u0', null)
    for (let i = 1; i < 200; i++) body += user(`u${i}`, `u${i - 1}`).replace('"hi"', JSON.stringify('z'.repeat(1000)))
    const { file } = setup(body + '{"torn":')
    const stats = await repairJsonlTail(file, { windowBytes: 16 * 1024, maxWindowBytes: 64 * 1024 })
    expect(stats).toMatchObject({ repaired: true, droppedUnparseable: 1, droppedUnfinished: 0 })
    expect(readFileSync(file, 'utf8')).toBe(body)
  })

  it('skips the rewrite when another writer appended during the analysis', async () => {
    const head = prefix(10)
    const { dir, file } = setup(head + '{"torn":')
    const realStat = fsp.stat
    let calls = 0
    vi.spyOn(fsp, 'stat').mockImplementation(async (...args: Parameters<typeof fsp.stat>) => {
      const st = await realStat(...args)
      // After the first stat (the analysis snapshot), a writer appends.
      if (++calls === 1) await fsp.appendFile(file, '\n' + user('late', 'p9'))
      return st
    })
    const stats = await repairJsonlTail(file)
    expect(stats.repaired).toBe(false)
    expect(readFileSync(file, 'utf8')).toContain('"uuid":"late"')
    expect(readdirSync(dir).filter((f) => f.includes('.bak-'))).toEqual([])
  })
})
