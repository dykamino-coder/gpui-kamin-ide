import 'reflect-metadata'
import { it, vi, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createCompactLinkStore } from './compact-links'
import { UnifiedLog } from '../conversation/unified-log'
import { claudeModelSwitch } from './claude-model-switch'
import { claudeContinuation } from './claude-journal'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { singleEngineSwitchesPath } from '../conversation/switch-record'
import { heldNoticesPath } from './claude-held-notices'
vi.mock('../conversation/media', () => ({ nativeMedia: async (items: unknown) => items }))
let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recheck86-'))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('USERPROFILE', dir)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  UnifiedLog.resetForTests()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})
const err = () => Object.assign(new Error('injected read failure'), { code: 'EIO' })
const id = '00000000-0000-4000-8000-0000000000cc'
const original =
  JSON.stringify({
    type: 'assistant',
    uuid: 'a1',
    parentUuid: null,
    sessionId: id,
    timestamp: '2026-12-05T11:00:00Z',
    message: { role: 'assistant', content: 'previous' },
  }) + '\n'
const target = { engine: 'claude' as const, model: 'opus', label: 'Opus' }
it.each(['tail', 'parent'])('append after unreadable %s', (kind) => {
  const file = path.join(dir, 'log.jsonl')
  const raw = original + (kind === 'tail' ? '{"uuid":"torn' : '')
  fs.writeFileSync(file, raw)
  const read = fs.readSync
  let hit = 0
  vi.spyOn(fs, 'readSync').mockImplementation(
    new Proxy(read, {
      apply(target, self, args) {
        if (!hit && args[3] === (kind === 'tail' ? 1 : Buffer.byteLength(raw))) {
          hit++
          throw err()
        }
        return Reflect.apply(target, self, args)
      },
    }),
  )
  let error
  try {
    UnifiedLog.of(file).appendSwitchMarker(target, id)
  } catch (e) {
    error = e
  }
  expect(hit).toBe(1)
  expect.soft(fs.readFileSync(file, 'utf8')).toBe(raw)
  expect(error).toMatchObject({ code: 'EIO' })
  expect(UnifiedLog.of(file).appendSwitchMarker(target, id).parentUuid).toBe('a1')
})
it('resume cannot resolve a stale chat while its compact map is unreadable', async () => {
  const file = path.join(dir, 'links.json'),
    tip = '00000000-0000-4000-8000-0000000000dd'
  fs.writeFileSync(file, JSON.stringify({ [id]: tip }))
  const store = createCompactLinkStore(file)
  vi.spyOn(fsp, 'open').mockRejectedValueOnce(err())
  let result
  try {
    await store.loadFor(id)
    result = store.follow(id)
  } catch {
    result = 'rejected'
  }
  await store.loadFor(id)
  expect(store.follow(id)).toBe(tip)
  expect(result).toBe('rejected')
})
const restart = () =>
  claudeModelSwitch.restart!({ settingsDir: dir } as import('../types/pty').PtySession, id, {
    engine: 'claude',
    fromModel: 'sonnet',
    toModel: 'opus',
    continuation: claudeContinuation,
  })

it.each([1, 2])('restart: read failure no. %i of an existing notice file', async (n) => {
  const file = nativeTranscriptPath({ settingsDir: dir, nativeId: id })!
  expect(file.startsWith(dir)).toBe(true)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, original)
  const notices = heldNoticesPath(file)
  fs.writeFileSync(notices, '[]')
  const read = fs.readFileSync
  let hits = 0
  vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
    if (args[0] === notices && ++hits === n) throw err()
    return read(...args)
  }) as typeof fs.readFileSync)
  await expect(restart()).rejects.toMatchObject({ code: 'EIO' })
  expect(hits).toBe(n)
  expect(fs.existsSync(singleEngineSwitchesPath(file))).toBe(false)
})

it.each(['cursor', 'transcript'])('only a real turn needs the %s and reports its read error', async (kind) => {
  const file = nativeTranscriptPath({ settingsDir: dir, nativeId: id })!
  expect(file.startsWith(dir)).toBe(true)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, original)
  const cursor = file + '.bridge-sync.json'
  fs.writeFileSync(cursor, '[]')
  let hits = 0
  const read = fs.readFileSync
  vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
    if (kind === 'cursor' && args[0] === cursor && ++hits === 1) throw err()
    return read(...args)
  }) as typeof fs.readFileSync)
  const open = fsp.open
  vi.spyOn(fsp, 'open').mockImplementation(async (...args) => {
    if (kind === 'transcript' && args[0] === file && args[1] === 'r+' && ++hits === 1) throw err()
    return open(...args)
  })
  await restart()
  expect(hits).toBe(0)
  const notices = fs.readFileSync(heldNoticesPath(file), 'utf8')
  const entry = { ...JSON.parse(original), uuid: 'next', type: 'user', message: { role: 'user', content: 'next' } }
  await expect(
    claudeContinuation.sync!(
      { engine: 'claude', settingsDir: dir, nativeId: id, model: 'opus' },
      [{ entry, offset: 0, end: 1 }],
      { conversationId: id, log: file },
    ),
  ).rejects.toMatchObject({ code: 'EIO' })
  expect(hits).toBe(1)
  expect(fs.readFileSync(file, 'utf8')).toBe(original)
  expect(fs.readFileSync(heldNoticesPath(file), 'utf8')).toBe(notices)
})

it.each(['msg_good', 'x'])('a failed notice write must not cut a real reply with id %s', async (mid) => {
  const file = nativeTranscriptPath({ settingsDir: dir, nativeId: id })!
  expect(file.startsWith(dir)).toBe(true)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const answer = JSON.parse(original)
  Object.assign(answer.message, {
    id: mid,
    model: 'claude-sonnet-4-6',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: 'last-real-answer' }],
  })
  const raw = JSON.stringify(answer) + '\n'
  fs.writeFileSync(file, raw)
  let hits = 0
  const rename = fs.renameSync
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === heldNoticesPath(file) && ++hits === 1) throw err()
    rename(from, to)
  })
  await expect(restart()).rejects.toMatchObject({ code: 'EIO' })
  expect(hits).toBe(1)
  expect(fs.existsSync(singleEngineSwitchesPath(file))).toBe(false)
  expect(fs.existsSync(heldNoticesPath(file))).toBe(false)
  expect(fs.readFileSync(file, 'utf8')).toBe(raw)
  const undo = await restart()
  expect(fs.readFileSync(file, 'utf8')).toBe(raw)
  expect(JSON.parse(fs.readFileSync(singleEngineSwitchesPath(file), 'utf8')).afterByte).toBe(Buffer.byteLength(raw))
  await undo()
  expect(fs.readFileSync(file, 'utf8')).toBe(raw)
  expect(fs.existsSync(singleEngineSwitchesPath(file))).toBe(false)
  expect(fs.existsSync(heldNoticesPath(file))).toBe(false)
})
