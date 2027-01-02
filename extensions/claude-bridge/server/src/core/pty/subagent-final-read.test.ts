import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { afterEach, beforeEach, it, vi, expect } from 'vitest'
import { CodexSubagentTranscripts } from '../codex/subagent-transcripts'
import { restoreSubagentHistory } from '../codex/subagent-history'
import { AntigravityChildTranscript } from './antigravity-child-transcript'
import { registeredTimerCounts } from '../utils/registered-timers'
let dir: string
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'child-recheck-')))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

it.each(['listing', 'list retry', 'delayed append'])(
  'protects live rows across thread/list during %s',
  async (mode) => {
    const retry = mode === 'list retry'
    const stop = new AbortController()
    const file = () => path.join(dir, 't1.jsonl')
    const published = path.join(dir, 't1', 'subagents', 'agent-c1.jsonl')
    const current = new CodexSubagentTranscripts(file, '/w', stop.signal)
    const replay = new CodexSubagentTranscripts(file, '/w', stop.signal)
    const release = Promise.withResolvers<void>()
    let lists = 0
    const host = {
      rpc: {
        request: async (method: string) => {
          if (method === 'thread/list') {
            if (++lists === 1 && retry) throw new Error('EIO')
            await release.promise
            return { data: [{ id: 'c1' }, { id: 'c2' }] }
          }
          return { data: [{ turnId: 'cu', item: { type: 'agentMessage', id: 'a', text: 'older answer' } }] }
        },
      },
    }
    const write = () =>
      current.write('c1', {
        kind: 'message.assistant',
        id: 'live',
        text: 'LIVE DATA',
        turnId: 'active',
        threadId: 'c1',
        at: Date.now(),
      })
    const delayed = mode === 'delayed append'
    try {
      if (delayed) {
        const open = fs.openSync
        let refused = 0
        const fault = vi.spyOn(fs, 'openSync').mockImplementation((file, flags, attrs) => {
          if (file === published && flags === 'a') {
            refused++
            throw Object.assign(new Error('EIO'), { code: 'EIO' })
          }
          return open(file, flags, attrs)
        })
        try {
          write()
        } finally {
          fault.mockRestore()
        }
        expect(refused).toBe(1)
        expect(fs.existsSync(published)).toBe(false)
      }
      const pending = restoreSubagentHistory(
        host as unknown as Parameters<typeof restoreSubagentHistory>[0],
        't1',
        replay,
      )
      if (retry) await pending
      if (!delayed) write()
      await vi.waitFor(() => expect(fs.readFileSync(published, 'utf8')).toContain('LIVE DATA'), { timeout: 5000 })
      const before = fs.readFileSync(published, 'utf8')
      release.resolve()
      await pending
      await vi.waitFor(() => expect(replay.has('c2')).toBe(true), { timeout: 6000 })
      expect(lists).toBe(retry ? 2 : 1)
      expect(fs.readFileSync(published, 'utf8')).toBe(before)
    } finally {
      release.resolve()
      stop.abort()
    }
  },
  15000,
)

it.each([false, true])('Codex, live writer starts between attempts=%s', async (live) => {
  const stop = new AbortController()
  const file = () => path.join(dir, 't1.jsonl')
  const published = path.join(dir, 't1', 'subagents', 'agent-c1.jsonl')
  const current = new CodexSubagentTranscripts(file, '/w', stop.signal)
  const replay = new CodexSubagentTranscripts(file, '/w', stop.signal)
  let attempts = 0
  const host = {
    rpc: {
      request: async (method: string, params: { cursor?: string }) => {
        if (method === 'thread/list') return { data: [{ id: 'c1', parentThreadId: 't1' }] }
        if (!params.cursor)
          return {
            data: [{ turnId: 'cu', item: { type: 'agentMessage', id: 'a', text: 'old answer' } }],
            nextCursor: 'second',
          }
        if (++attempts === 1) throw new Error('EIO')
        return { data: [] }
      },
    },
  }
  try {
    expect(
      await restoreSubagentHistory(host as unknown as Parameters<typeof restoreSubagentHistory>[0], 't1', replay, []),
    ).toBe(0)
    if (live) {
      current.write('c1', {
        kind: 'message.assistant',
        id: 'live',
        text: 'LIVE DATA',
        turnId: 'active',
        threadId: 'c1',
        at: Date.now(),
      } as never)
      await vi.waitFor(() => expect(fs.readFileSync(published, 'utf8')).toContain('LIVE DATA'), { timeout: 5000 })
    }
    if (!live) await vi.waitFor(() => expect(replay.has('c1')).toBe(true), { timeout: 6000 })
    else
      await vi.waitFor(() => expect(registeredTimerCounts().byKind['core.codex.subagent-history']).toBeUndefined(), {
        timeout: 6000,
      })
    if (live) expect(replay.has('c1')).toBe(false)
    expect(fs.readFileSync(published, 'utf8')).toContain(live ? 'LIVE DATA' : 'old answer')
  } finally {
    stop.abort()
  }
})
it.each(['normal', 'output fault', 'last read fault', 'first read fault'])(
  'Antigravity final drain %s',
  async (mode) => {
    const parent = randomUUID(),
      child = randomUUID()
    const file = (id: string) => path.join(dir, 'brain', id, '.system_generated/logs/transcript_full.jsonl')
    const log = file(child)
    fs.mkdirSync(path.dirname(log), { recursive: true })
    const owner = { input: file(parent), output: path.join(dir, parent + '.jsonl') }
    const published = path.join(dir, parent, 'subagents', 'agent-' + child + '.jsonl')
    let stopped = false
    const projection = new AntigravityChildTranscript(owner, parent, child, 'reviewer', () => stopped)
    const append = (index: number, content: string) =>
      fs.appendFileSync(
        log,
        JSON.stringify({ step_index: index, type: 'PLANNER_RESPONSE', status: 'DONE', content }) + '\n',
      )
    const kind = 'core.pty.antigravity-child-transcript'
    fs.writeFileSync(
      log,
      JSON.stringify({
        step_index: 0,
        type: 'SYSTEM_MESSAGE',
        source: 'SYSTEM',
        status: 'DONE',
        content: '<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=' + parent + ' priority=HIGH content=Review',
      }) + '\n',
    )
    append(1, 'First')
    projection.update()
    await setImmediate()
    expect(fs.readFileSync(published, 'utf8')).toContain('First')
    let failed = false
    try {
      if (mode === 'output fault') {
        // The last read of a finished agent writes its rows by path, without holding the thread.
        const append = fs.promises.appendFile
        vi.spyOn(fs.promises, 'appendFile').mockImplementation(async (...args) => {
          if (!failed && String(args[1]).includes('FINAL DATA')) {
            failed = true
            throw Object.assign(new Error('disk busy'), { code: 'EIO' })
          }
          return append(...args)
        })
      }
      const offset = fs.statSync(log).size
      append(2, 'FINAL DATA')
      const eof = fs.statSync(log).size
      if (mode.endsWith('read fault')) {
        const read = fs.readSync
        vi.spyOn(fs, 'readSync').mockImplementation(
          new Proxy(read, {
            apply(target, self, args) {
              if (!failed && args[4] === (mode === 'last read fault' ? eof : offset)) {
                failed = true
                throw Object.assign(new Error('read failed'), { code: 'EIO' })
              }
              return Reflect.apply(target, self, args)
            },
          }),
        )
      }
      projection.update(true)
      // The read takes several turns of the loop; afterwards a timer owns the check of the end.
      await vi.waitFor(
        () => {
          expect(failed).toBe(mode !== 'normal')
          expect(registeredTimerCounts().byKind[kind]).toBeTruthy()
        },
        { timeout: 3000, interval: 5 },
      )
      const settled = () => {
        expect(registeredTimerCounts().byKind[kind]).toBeUndefined()
        const result = fs.readFileSync(published, 'utf8')
        expect(result.match(/First/g)).toHaveLength(1)
        expect(result.match(/FINAL DATA/g)).toHaveLength(1)
      }
      // No timer alone is no end: none is registered while a read is under way.
      await vi.waitFor(settled, { timeout: 6000 })
      await setTimeout(300)
      settled()
    } finally {
      stopped = true
    }
  },
)
