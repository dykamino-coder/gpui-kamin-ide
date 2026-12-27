import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { CodexSubagentTranscripts } from './subagent-transcripts'
import { ChildAgentIndex } from '../pty/child-agent-index'

it('records the launch model even when stopped before an answer', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-stopped-'))
  const transcripts = new CodexSubagentTranscripts(() => path.join(dir!, 'parent.jsonl'))
  transcripts.write('child', {
    kind: 'session.started',
    engine: 'codex',
    threadId: 'child',
    model: 'gpt-6.3-astra',
    resumed: false,
    at: 0,
  })
  transcripts.write('child', {
    kind: 'session.exited',
    threadId: 'child',
    at: 1,
    code: null,
    signal: null,
    reason: 'closed',
  } as any)
  const index = new ChildAgentIndex()
  await index.scan([path.join(dir, 'parent', 'subagents')])
  expect(index.take([{ call: 'spawn', child: 'child', status: 'stopped' }])?.[0]).toMatchObject({
    model: 'gpt-6.3-astra',
    state: 'stopped',
  })
})

// A ChatGPT subagent's events land where the transcript watcher reads a Claude
// subagent's file: the Agents panel shows both the same way.

let dir: string | undefined
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

it("writes a subagent's transcript beside the thread's, as its side chain", () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-subagents-'))
  const transcript = path.join(dir, 't1.jsonl')
  const transcripts = new CodexSubagentTranscripts(() => transcript, '/w')
  const at = Date.now()
  transcripts.write('c1', {
    kind: 'message.user',
    threadId: 'c1',
    at,
    id: 'q',
    turnId: 'cu',
    text: 'Read the README.',
  } as any)
  transcripts.write('c1', {
    kind: 'message.assistant',
    threadId: 'c1',
    at,
    id: 'a',
    turnId: 'cu',
    text: 'Intro, Usage.',
  } as any)
  transcripts.write('c1', {
    kind: 'session.exited',
    threadId: 'c1',
    at,
    code: null,
    signal: null,
    reason: 'closed',
  } as any)
  transcripts.write('../escape', {
    kind: 'message.assistant',
    threadId: 'x',
    at,
    id: 'b',
    turnId: 'x',
    text: 'no',
  } as any)
  const file = path.join(dir, 't1', 'subagents', 'agent-c1.jsonl')
  const entries = fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  expect(transcripts.has('c1')).toBe(true)
  expect(entries.at(-1)).toMatchObject({ type: 'system', subtype: 'session_exited', agentId: 'c1' })
  expect(entries.length).toBeGreaterThanOrEqual(2)
  expect(entries.every((e) => e.isSidechain === true && e.agentId === 'c1')).toBe(true)
  expect(JSON.stringify(entries)).toContain('Intro, Usage.')
  expect(JSON.parse(fs.readFileSync(file.replace('.jsonl', '.meta.json'), 'utf8'))).toMatchObject({
    agentType: 'subagent',
  })
  expect(fs.readdirSync(path.join(dir, 't1', 'subagents')).sort()).toEqual(['agent-c1.jsonl', 'agent-c1.meta.json'])
})
