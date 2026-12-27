import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CodexTranscripts } from '../pty/codex-transcripts'
import { registeredTimerCounts } from '../utils/registered-timers'
import { ChildRepairs } from './subagent-history'
import { noteLiveWrite } from './subagent-writes'
import { MAX_SUBAGENTS } from './codex-subagents'
import { CodexHost } from './codex-host'
import { FakeCodexProcess } from './fixtures/fake-process'
import { CodexSubagentTranscripts } from './subagent-transcripts'

let dir: string
let stop: AbortController
let host: CodexHost
let target: CodexSubagentTranscripts
let proc: FakeCodexProcess
let refuse: boolean
const file = (id: string) => path.join(dir, 'parent', 'subagents', 'agent-' + id + '.jsonl')
const read = (id: string) => fs.readFileSync(file(id), 'utf8')
const message = (threadId: string, text: string) =>
  target.write(
    threadId,
    { kind: 'message.assistant', threadId, at: 1, id: 'live-' + text.length, turnId: 't', text },
    'reviewer',
  )
const exit = (threadId: string) =>
  target.write(threadId, { kind: 'session.exited', threadId, at: 2, code: null, signal: null, reason: 'closed' })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'child-stall-'))
  stop = new AbortController()
  refuse = true
  proc = new FakeCodexProcess({
    'thread/list': ({ cursor }) =>
      cursor
        ? { data: [{ id: 'taken' }, { id: 'last' }] }
        : { data: Array.from({ length: MAX_SUBAGENTS }, (_, i) => ({ id: String(i) })), nextCursor: 'tail' },
    'thread/items/list': ({ cursor, threadId }) => {
      if (cursor && refuse) throw new Error('second page unavailable')
      const text = cursor ? 'native last ' + threadId : 'first'
      return {
        data: [{ turnId: 't', item: { type: 'agentMessage', id: cursor ? 'b' : 'a', text } }],
        nextCursor: cursor ? null : 'more',
      }
    },
  })
  host = new CodexHost(proc)
  target = new CodexSubagentTranscripts(
    () => path.join(dir, 'parent.jsonl'),
    '/w',
    stop.signal,
    () => host,
  )
})

afterEach(async () => {
  stop.abort()
  vi.restoreAllMocks()
  await host.close()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function fullDisk() {
  return vi.spyOn(fs, 'writeSync').mockImplementation(() => {
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
  })
}

it('queues no payload or per-child flush after ENOSPC, even across many exits, and cancels recovery', () => {
  const disk = fullDisk()
  for (let i = 0; i < 80; i++) {
    const id = 'child' + i
    for (let j = 0; j < 32; j++) message(id, j + 'x'.repeat(8192))
    exit(id)
    expect(target.has(id)).toBe(false)
  }
  disk.mockRestore()
  expect(registeredTimerCounts().byKind['core.codex.journal-file']).toBeUndefined()
  expect(registeredTimerCounts().byKind['core.codex.subagent-history']?.deadlines).toBe(1)
  stop.abort()
  expect(registeredTimerCounts().byKind['core.codex.subagent-history']).toBeUndefined()
  expect(target.has('child0')).toBe(false)
})

it('rebuilds a closed child from the native pages without reopening or publishing a failed replay', async () => {
  message('c1', 'first')
  const disk = fullDisk()
  message('c1', 'lost live copy')
  exit('c1')
  expect(target.has('c1')).toBe(false)
  disk.mockRestore()
  await vi.waitFor(() => expect(proc.requests('thread/items/list')).toHaveLength(2))
  expect(read('c1')).toContain('first')
  expect(target.has('c1')).toBe(false)
  refuse = false
  await vi.waitFor(() => expect(target.has('c1')).toBe(true), { timeout: 5000 })
  expect(read('c1').match(/first/g)).toHaveLength(1)
  expect(read('c1').match(/native last c1/g)).toHaveLength(1)
  expect(read('c1')).not.toContain('lost live copy')
})

it('repairs an open child, leaving its exit for the real close', async () => {
  refuse = false
  message('c1', 'first')
  const disk = fullDisk()
  message('c1', 'lost live copy')
  disk.mockRestore()
  await vi.waitFor(() => expect(read('c1')).toContain('native last c1'))
  expect(target.has('c1')).toBe(false)
  message('c1', 'still working')
  exit('c1')
  expect(target.has('c1')).toBe(true)
  expect(read('c1').match(/still working/g)).toHaveLength(1)
  expect(JSON.parse(read('c1').trim().split('\n').at(-2)!)).toMatchObject({ parentUuid: 'b' })
})

it('rediscovers overflow on later pages even while the first child cannot be read', async () => {
  const recovered = new Set<string>()
  const repairs = new ChildRepairs(
    () => host,
    path.join(dir, 'parent.jsonl'),
    stop.signal,
    async (_, child) => {
      if (child.id === '0' && refuse) throw new Error('one unavailable thread')
      recovered.add(child.id)
    },
  )
  for (let i = 0; i < MAX_SUBAGENTS; i++) repairs.request({ id: String(i), originals: new Map() })
  repairs.request({ id: 'last', originals: new Map() })
  noteLiveWrite(path.join(dir, 'parent.jsonl'), 'last', repairs)
  message('taken', 'another live session')
  await vi.waitFor(() => expect(recovered.has('last')).toBe(true))
  expect(proc.requests('thread/list')).toHaveLength(2)
  expect(recovered.has('taken')).toBe(false)
  expect(recovered.size).toBe(MAX_SUBAGENTS)
  expect(recovered.has('0')).toBe(false)
  refuse = false
  await vi.waitFor(() => expect(recovered.has('0')).toBe(true))
})

it('leaves a stopped child incomplete and cancels its outstanding replay', async () => {
  message('c1', 'first')
  const disk = fullDisk()
  message('c1', 'later')
  target.write('c1', { kind: 'session.exited', threadId: 'c1', at: 2, code: null, signal: null, reason: 'stopped' })
  disk.mockRestore()
  await vi.waitFor(() => expect(registeredTimerCounts().byKind['core.codex.subagent-history']).toBeUndefined())
  expect(proc.requests('thread/items/list')).toHaveLength(0)
  expect(target.has('c1')).toBe(false)
})

it.each([false, true])(
  'never overwrites a different live writer during backoff, after first attempt=%s',
  async (retry) => {
    message('c1', 'first')
    const disk = fullDisk()
    message('c1', 'lost')
    exit('c1')
    disk.mockRestore()
    if (retry) await vi.waitFor(() => expect(proc.requests('thread/items/list')).toHaveLength(2))
    const other = new CodexSubagentTranscripts(() => path.join(dir, 'parent.jsonl'))
    other.write('c1', {
      kind: 'message.assistant',
      threadId: 'c1',
      at: 3,
      id: 'new',
      turnId: 't',
      text: 'other session',
    })
    refuse = false
    await vi.waitFor(() => expect(registeredTimerCounts().byKind['core.codex.subagent-history']).toBeUndefined())
    expect(read('c1')).toContain('other session')
    expect(target.has('c1')).toBe(false)
  },
)

it('cancels the old parent repair when the chat opens a different thread', async () => {
  const chat = new CodexTranscripts({ id: 's', settingsDir: dir } as never, path.join(dir, 'parent.jsonl'), '/w', {
    agent: () => ({ host }) as never,
    busy: () => false,
    observe: () => {},
  })
  try {
    target = chat.subagents
    message('c1', 'first')
    const disk = fullDisk()
    message('c1', 'later')
    exit('c1')
    disk.mockRestore()
    expect(registeredTimerCounts().byKind['core.codex.subagent-history']?.deadlines).toBe(1)
    chat.open('next', null)
    expect(registeredTimerCounts().byKind['core.codex.subagent-history']).toBeUndefined()
    expect(chat.subagents.has('c1')).toBe(false)
  } finally {
    chat.dispose()
    await chat.close()
  }
})
