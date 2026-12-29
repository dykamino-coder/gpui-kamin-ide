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
it.each([
  [1, 'notice'],
  [2, 'notice'],
  [1, 'cursor'],
] as const)('restart: read failure no. %i of an existing %s file', async (n, kind) => {
  const file = nativeTranscriptPath({ settingsDir: dir, nativeId: id })!
  expect(file.startsWith(dir)).toBe(true)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, original)
  const notices = kind === 'notice' ? heldNoticesPath(file) : file + '.bridge-sync.json'
  fs.writeFileSync(notices, '[]')
  const read = fs.readFileSync
  let hits = 0
  vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
    if (args[0] === notices && ++hits === n) throw err()
    return read(...args)
  }) as typeof fs.readFileSync)
  let error
  try {
    await claudeModelSwitch.restart!({ settingsDir: dir } as import('../types/pty').PtySession, id, {
      engine: 'claude',
      fromModel: 'sonnet',
      toModel: 'opus',
      continuation: claudeContinuation,
    })
  } catch (e) {
    error = e
  }
  expect(hits).toBe(n)
  expect.soft(fs.existsSync(singleEngineSwitchesPath(file))).toBe(false)
  expect(error).toBeTruthy()
})

it.each(['msg_good', 'x'])('writer error after indexing a %s id must not cut a real reply', async (mid) => {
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
  let hits = 0,
    beforeError = ''
  const open = fsp.open
  vi.spyOn(fsp, 'open').mockImplementation(async (...args) => {
    if (args[0] === file && args[1] === 'r+' && hits++ === 0) {
      beforeError = fs.readFileSync(file, 'utf8')
      throw err()
    }
    return open(...args)
  })
  let error
  try {
    await claudeModelSwitch.restart!({ settingsDir: dir } as import('../types/pty').PtySession, id, {
      engine: 'claude',
      fromModel: 'sonnet',
      toModel: 'opus',
      continuation: claudeContinuation,
    })
  } catch (e) {
    error = e
  }
  expect(error).toMatchObject({ code: 'EIO' })
  expect(hits).toBe(1)
  expect(fs.existsSync(singleEngineSwitchesPath(file))).toBe(false)
  const result = fs.readFileSync(file, 'utf8')
  expect(result).toBe(beforeError)
  expect(JSON.parse(beforeError).message.content).toEqual(answer.message.content)
  expect(result.endsWith('\n'), result).toBe(true)
  expect(JSON.parse(result).message.content).toEqual(answer.message.content)
  const undo = await claudeModelSwitch.restart!({ settingsDir: dir } as import('../types/pty').PtySession, id, {
    engine: 'claude',
    fromModel: 'sonnet',
    toModel: 'opus',
    continuation: claudeContinuation,
  })
  const repaired = fs.readFileSync(file, 'utf8')
  expect(JSON.parse(fs.readFileSync(singleEngineSwitchesPath(file), 'utf8')).afterByte).toBe(
    Buffer.byteLength(repaired),
  )
  undo()
  expect(fs.readFileSync(file, 'utf8')).toBe(repaired)
  expect(JSON.parse(repaired).message.content).toEqual(answer.message.content)
  expect(fs.existsSync(heldNoticesPath(file))).toBe(false)
})
