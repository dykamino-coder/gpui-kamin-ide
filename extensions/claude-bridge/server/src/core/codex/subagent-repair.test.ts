import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CodexHost } from './codex-host'
import { MAX_SUBAGENTS } from './codex-subagents'
import { CodexSubagentTranscripts } from './subagent-transcripts'

let dir: string
let over: AbortController
let target: CodexSubagentTranscripts
let replies: { turnId: string; item: { type: string; id: string; text: string } }[]
let seen: string[]
const parent = () => path.join(dir, 'thread.jsonl')
const file = (id: string) => path.join(dir, 'thread', 'subagents', 'agent-' + id + '.jsonl')
const read = (id: string) => fs.readFileSync(file(id), 'utf8')
const reply = (id: string, text: string) => ({ turnId: 't', item: { type: 'agentMessage', id, text } })
const say = (threadId: string, id: string, text: string, writer = target) =>
  writer.write(threadId, { kind: 'message.assistant', threadId, at: 1, turnId: 't', id, text })
const end = (threadId: string, reason: 'closed' | 'stopped' = 'closed') =>
  target.write(threadId, { kind: 'session.exited', threadId, at: 2, code: null, signal: null, reason })

function full(run: () => void) {
  const open = fs.openSync
  const fault = vi.spyOn(fs, 'openSync').mockImplementation((p, flags, mode) => {
    if (flags === 'a' && String(p).endsWith('.jsonl')) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    return open(p, flags, mode)
  })
  try {
    run()
  } finally {
    fault.mockRestore()
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-proof-'))
  over = new AbortController()
  replies = [reply('a', 'first'), reply('b', 'durable reply')]
  seen = []
  const host = {
    rpc: {
      request(method: string, { threadId }: { threadId: string }) {
        if (method === 'thread/list') return { data: ['stopped', 'live', 'overflow'].map((id) => ({ id })) }
        seen.push(threadId)
        return { data: replies }
      },
    },
  } as unknown as CodexHost
  target = new CodexSubagentTranscripts(parent, '/w', over.signal, () => host)
})

afterEach(() => {
  over.abort()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

it('keeps the exact durable prefix when a stale page omits an answer or shortens it', async () => {
  say('c', 'a', 'first')
  say('c', 'b', 'durable reply')
  const before = read('c')
  full(() => end('c'))
  replies = [reply('a', 'f')]
  await vi.waitFor(() => expect(seen).toContain('c'))
  replies = [reply('a', 'f'), reply('b', 'durable reply')]
  await vi.waitFor(() => expect(target.has('c')).toBe(true), { timeout: 5000 })
  expect(read('c').startsWith(before)).toBe(true)
  expect(read('c').match(/durable reply/g)).toHaveLength(1)
  expect(read('c').match(/session_exited/g)).toHaveLength(1)
})

it('does not seal a history before its last refused answer is available', async () => {
  const all = replies
  replies = replies.slice(0, 1)
  full(() => {
    say('c', 'a', 'first')
    say('c', 'b', 'durable reply')
    end('c')
  })
  await vi.waitFor(() => expect(seen).toContain('c'))
  replies = all
  await vi.waitFor(() => expect(target.has('c')).toBe(true), { timeout: 5000 })
  expect(read('c')).toContain('durable reply')
})

it('a competing replay that aborts does not consume the repair', async () => {
  say('c', 'a', 'first')
  const attempts = vi.spyOn(target, 'restore')
  full(() => end('c'))
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  async function* competing() {
    yield { kind: 'message.assistant', id: 'a', turnId: 't', threadId: 'c', at: 1, text: 'first' } as const
    started.resolve()
    await release.promise
    throw new Error('aborted')
  }
  const other = new CodexSubagentTranscripts(parent, '/w', over.signal)
  const replay = other.restore('c', competing()).catch(() => false)
  await started.promise
  await vi.waitFor(() => expect(attempts).toHaveBeenCalled())
  release.resolve()
  expect(await replay).toBe(false)
  await vi.waitFor(() => expect(target.has('c')).toBe(true), { timeout: 4000 })
  expect(read('c').match(/session_exited/g)).toHaveLength(1)
})

it('only repairs the failed children, including the one beyond the live limit', async () => {
  const other = new CodexSubagentTranscripts(parent, '/w', over.signal)
  say('live', 'a', 'other writer', other)
  say('stopped', 'a', 'first')
  end('stopped', 'stopped')
  const live = read('live'),
    stopped = read('stopped')
  full(() => {
    for (let i = 0; i <= MAX_SUBAGENTS; i++) {
      const id = i === MAX_SUBAGENTS ? 'overflow' : String(i)
      say(id, 'a', 'first')
      end(id)
    }
  })
  await vi.waitFor(() => expect(target.has('overflow')).toBe(true), { timeout: 30000 })
  expect(seen).not.toContain('live')
  expect(seen).not.toContain('stopped')
  expect(read('live')).toBe(live)
  expect(read('stopped')).toBe(stopped)
}, 45000)
