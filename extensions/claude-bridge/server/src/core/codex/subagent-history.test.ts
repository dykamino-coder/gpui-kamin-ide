import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
  dir = testDirectorySync(path.join(os.tmpdir(), 'codex-subagent-history-'))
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
    fs.writeFileSync(file('c2'), '{"kept":true}\n')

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
    expect(fs.readFileSync(file('c2'), 'utf8')).toBe('{"kept":true}\n')
    expect(proc.requests('thread/items/list').map((p) => p.threadId)).not.toContain('c2')
    for (const method of ['thread/resume', 'turn/start', 'thread/start']) expect(proc.requests(method)).toEqual([])
    await host.close()
  })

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
