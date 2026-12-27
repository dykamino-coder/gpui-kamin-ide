import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexHost } from './codex-host'
import { FakeCodexProcess } from './fixtures/fake-process'
import { CodexSubagentTranscripts } from './subagent-transcripts'
import { restoreSubagentHistory } from './subagent-history'

// A resumed ChatGPT conversation shows the subagents its thread spawned in
// earlier runs, as finished agents, like a resumed Claude conversation shows
// its subagent transcripts. codex keeps them as threads of their own
// (Thread.parentThreadId, agentRole); a resume must not restart any of them.

let dir: string | undefined
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

const child = (id: string, agentRole: string | null = null) => ({
  id,
  parentThreadId: 't1',
  agentRole,
  agentNickname: null,
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_100,
})

function setup(handlers: Record<string, (params: any) => unknown>) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-subagent-history-'))
  const transcript = path.join(dir, 't1.jsonl')
  const proc = new FakeCodexProcess(handlers)
  const host = new CodexHost(proc)
  const transcripts = new CodexSubagentTranscripts(() => transcript, '/w')
  const file = (id: string) => path.join(dir!, 't1', 'subagents', `agent-${id}.jsonl`)
  return { proc, host, transcripts, file }
}

describe('a resumed ChatGPT conversation shows the subagents of its earlier runs', () => {
  it('writes each missing subagent as a finished agent, with its role, and restarts none', async () => {
    const pages: Record<string, unknown> = {
      first: {
        data: [
          { turnId: 'cu', item: { type: 'userMessage', id: 'q', content: [{ type: 'text', text: 'Review x.ts' }] } },
        ],
        nextCursor: 'more',
      },
      more: {
        data: [{ turnId: 'cu', item: { type: 'agentMessage', id: 'a', text: 'x.ts looks fine.' } }],
        nextCursor: null,
      },
    }
    const { proc, host, transcripts, file } = setup({
      'thread/list': () => ({ data: [child('c1', 'reviewer'), child('c2')], nextCursor: null }),
      'thread/items/list': (params) => (params.threadId === 'c1' ? pages[params.cursor ?? 'first'] : { data: [] }),
    })
    // c2 was followed live in an earlier run: its transcript is already there.
    fs.mkdirSync(path.dirname(file('c2')), { recursive: true })
    fs.writeFileSync(file('c2'), '{"type":"system","subtype":"session_exited","agentId":"c2"}\n')

    expect(await restoreSubagentHistory(host, 't1', transcripts)).toBe(1)

    const [list] = proc.requests('thread/list')
    expect(list).toMatchObject({ ancestorThreadId: 't1' })
    expect(list.sourceKinds).toEqual(expect.arrayContaining(['subAgentThreadSpawn']))
    const text = fs.readFileSync(file('c1'), 'utf8')
    expect(text).toContain('Review x.ts')
    expect(text).toContain('x.ts looks fine.')
    expect(text.indexOf('Review x.ts')).toBeLessThan(text.indexOf('x.ts looks fine.'))
    expect(JSON.parse(fs.readFileSync(file('c1').replace('.jsonl', '.meta.json'), 'utf8'))).toMatchObject({
      agentType: 'reviewer',
      engine: 'codex',
    })
    expect(fs.readFileSync(file('c2'), 'utf8')).toBe('{"type":"system","subtype":"session_exited","agentId":"c2"}\n')
    expect(proc.requests('thread/items/list').map((p) => p.threadId)).not.toContain('c2')
    for (const method of ['thread/resume', 'turn/start', 'thread/start']) expect(proc.requests(method)).toEqual([])
    await host.close()
  })

  it.each(['', '{"prefix":true}\n', '{"type":"system","subtype":"session_exited","agentId":"c1"}'])(
    'repairs a partial history only after reading all pages (%#)',
    async (partial) => {
      let fail = true
      const { host, transcripts, file, proc } = setup({
        'thread/list': () => ({ data: [child('c1')] }),
        'thread/items/list': ({ cursor }) => {
          if (!cursor) return { data: [], nextCursor: 'second' }
          if (fail) throw new Error('EIO')
          return { data: [{ turnId: 'cu', item: { type: 'agentMessage', id: 'a', text: 'complete answer' } }] }
        },
      })
      fs.mkdirSync(path.dirname(file('c1')), { recursive: true })
      fs.writeFileSync(file('c1'), partial)
      expect(await restoreSubagentHistory(host, 't1', transcripts)).toBe(0)
      expect(fs.readFileSync(file('c1'), 'utf8')).toBe(partial)
      expect(transcripts.has('c1')).toBe(false)
      fail = false
      expect(await restoreSubagentHistory(host, 't1', transcripts)).toBe(1)
      expect(transcripts.has('c1')).toBe(true)
      expect(fs.readFileSync(file('c1'), 'utf8').match(/complete answer/g)).toHaveLength(1)
      expect(await restoreSubagentHistory(host, 't1', transcripts)).toBe(0)
      expect(proc.requests('thread/items/list')).toHaveLength(4)
      await host.close()
    },
  )

  it('finishes after a transient error even beyond the former 2000 item cutoff', async () => {
    const stop = new AbortController()
    let failed = false
    const { host, file } = setup({
      'thread/list': () => ({ data: [child('c1')] }),
      'thread/items/list': ({ cursor }) => {
        const page = Number(cursor ?? 0)
        if (page === 10) {
          if (!failed) {
            failed = true
            throw new Error('EIO')
          }
          return { data: [{ turnId: 'cu', item: { type: 'agentMessage', id: 'last', text: 'after cutoff' } }] }
        }
        return {
          data: Array.from({ length: 200 }, (_, i) => ({
            turnId: 'cu',
            item: { type: 'agentMessage', id: page + '-' + i, text: 'item' },
          })),
          nextCursor: String(page + 1),
        }
      },
    })
    const transcripts = new CodexSubagentTranscripts(() => path.join(dir!, 't1.jsonl'), '/w', stop.signal)
    try {
      expect(await restoreSubagentHistory(host, 't1', transcripts)).toBe(0)
      expect(failed).toBe(true)
      expect(fs.existsSync(file('c1'))).toBe(false)
      await vi.waitFor(() => expect(transcripts.has('c1')).toBe(true), { timeout: 5000 })
      expect(fs.readFileSync(file('c1'), 'utf8').match(/after cutoff/g)).toHaveLength(1)
    } finally {
      stop.abort()
      await host.close()
    }
  }, 15000)

  it('a codex without the subagent listing leaves the conversation as it is', async () => {
    const { host, transcripts } = setup({
      'thread/list': () => {
        throw new Error('thread/list.ancestorThreadId requires experimentalApi')
      },
    })
    await expect(restoreSubagentHistory(host, 't1', transcripts)).resolves.toBe(0)
    await host.close()
  })
})

it('retries discovery if listing children failed before the first page', async () => {
  let first = true
  const stop = new AbortController()
  const { host } = setup({
    'thread/list': () => {
      if (first) {
        first = false
        throw new Error('transient')
      }
      return { data: [child('c1')] }
    },
    'thread/items/list': () => ({ data: [] }),
  })
  const target = new CodexSubagentTranscripts(() => path.join(dir!, 't1.jsonl'), '/w', stop.signal)
  try {
    await restoreSubagentHistory(host, 't1', target)
    await vi.waitFor(() => expect(target.has('c1')).toBe(true), { timeout: 5000 })
  } finally {
    stop.abort()
    await host.close()
  }
})
