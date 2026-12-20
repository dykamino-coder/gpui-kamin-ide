import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CodexHost } from './codex-host'
import { CodexAgentSession } from './codex-session'
import { FakeCodexProcess, flush } from './fixtures/fake-process'
import { followActivity } from './follow-activity'
import { CodexTranscriptProjector } from './transcript'
import { CodexSubagentTranscripts } from './subagent-transcripts'
import { agentTree, expectedTree } from '../pty/subagent-tree.test-support'

// A ChatGPT subagent arrives as app-server notifications: the parent's
// collabAgentToolCall spawn item (with the child's thread and model), the
// child's own thread/started (parentThreadId, agentRole) and its turn. Bridge
// writes the session's journal and the children's side chains from them, the
// way session-codex follows a thread; the page's child index is read from those.

let dir: string | undefined
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

const thread = (id: string) => ({ thread: { id, model: 'gpt-5.5', cwd: '/w', path: null }, model: 'gpt-5.5' })

async function tree(together: boolean) {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tree-codex-')))
  const file = path.join(dir, 't1.jsonl')
  const proc = new FakeCodexProcess({
    'thread/start': () => thread('t1'),
    'turn/start': () => ({ turn: { id: 'u1', status: 'inProgress', error: null } }),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
  })
  const host = new CodexHost(proc)
  const agent = await CodexAgentSession.start({ host, cwd: '/w', model: 'gpt-5.5' })
  const projector = new CodexTranscriptProjector('/w')
  const transcripts = new CodexSubagentTranscripts(() => file, '/w')
  const append = (entries: object[]) =>
    entries.length && fs.appendFileSync(file, entries.map((e) => JSON.stringify(e) + '\n').join(''))
  const off = followActivity(
    agent,
    (event) => append(projector.project(event)),
    (id, event, role) => transcripts.write(id, event, role),
  )
  append(
    projector.project({
      kind: 'message.user',
      threadId: 't1',
      at: Date.now(),
      id: 'q',
      turnId: 'u1',
      text: 'Read the README and write a summary',
    } as any),
  )

  type Child = [id: string, role: string, model: string]
  /** One spawn item; several receivers are children it started at once. */
  const spawn = (parent: string, turn: string, children: Child[], prompt: string) => {
    for (const [id, role, model] of children)
      proc.notify('thread/started', { thread: { id, parentThreadId: parent, agentRole: role, model, cwd: '/w' } })
    const item = {
      type: 'collabAgentToolCall',
      id: `spawn-${children.map((c) => c[1]).join('-')}`,
      tool: 'spawnAgent',
      senderThreadId: parent,
      receiverThreadIds: children.map((c) => c[0]),
      prompt,
      model: children[0]![2],
    }
    proc.notify('item/started', { threadId: parent, turnId: turn, item: { ...item, status: 'inProgress' } })
    proc.notify('item/completed', { threadId: parent, turnId: turn, item: { ...item, status: 'completed' } })
  }
  const run = (child: string, turn: string, text: string, inside?: () => void) => {
    proc.notify('turn/started', { threadId: child, turn: { id: turn, status: 'inProgress', error: null } })
    proc.notify('item/completed', {
      threadId: child,
      turnId: turn,
      item: { type: 'agentMessage', id: `m-${turn}`, text },
    })
    inside?.()
    proc.notify('turn/completed', { threadId: child, turn: { id: turn, status: 'completed', error: null } })
  }

  proc.notify('turn/started', { threadId: 't1', turn: { id: 'u1', status: 'inProgress', error: null } })
  const reader: Child = ['c-reader', 'reader', 'gpt-5.6-luna']
  const writer: Child = ['c-writer', 'writer', 'gpt-6.3-astra']
  if (together) spawn('t1', 'u1', [reader, writer], 'Read the README and write a summary')
  else {
    spawn('t1', 'u1', [reader], 'Read the README')
    spawn('t1', 'u1', [writer], 'Write the summary')
  }
  await flush()
  run('c-reader', 'r1', 'Intro, Usage.')
  run('c-writer', 'w1', 'Writing', () => {
    spawn('c-writer', 'w1', [['c-nested', 'nested', 'gpt-5.6-luna']], 'Check the wording')
    run('c-nested', 'n1', 'Fine.')
  })
  proc.notify('turn/completed', { threadId: 't1', turn: { id: 'u1', status: 'completed', error: null } })
  await flush()
  await flush()
  off()

  const { rows } = await agentTree(file, path.join(dir, 't1', 'subagents'))
  await host.close()
  return rows
}

const expected = expectedTree({ reader: 'gpt-5.6-luna', writer: 'gpt-6.3-astra', nested: 'gpt-5.6-luna' })

it('ChatGPT: two children with distinct tasks and a nested call form the same tree as the app-server reported', async () => {
  expect(await tree(false)).toEqual(expected)
})

// codex names one prompt for the item: both children carry it.
it('ChatGPT: one spawn item naming two threads links each child to its own call', async () => {
  const shared = 'Read the README and write a summary'
  expect(await tree(true)).toEqual(expected.map((row) => (row.parent ? row : { ...row, task: shared })))
})
