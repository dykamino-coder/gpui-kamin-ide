import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import type { PtySession } from '../types/pty'
import { AntigravityTranscript } from './antigravity-transcript'
import {
  interruptChildren,
  observeAntigravityChild,
  observeAntigravitySubagents,
} from '../hooks/antigravity-subagent-hooks'
import { agentTree, expectedTree } from './subagent-tree.test-support'
vi.mock('../hooks/bridge-lifecycle', () => ({ runObservedLifecycle: vi.fn() }))

// An Antigravity subagent is its own conversation: the parent's invoke_subagent
// call (agy 1.5.30 form) returns a creation receipt, the child runs in
// `brain/<child>/.system_generated/logs/transcript_full.jsonl`, and the hooks of
// every conversation reach the one agy process. Bridge projects the parent's
// journal and each child's side chain from those, as the launch's hooks do.

let dir: string | undefined
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

async function run(stop: boolean, together = false) {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tree-agy-')))
  const [main, reader, writer, nested] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  const journal = (id: string) => path.join(dir!, 'brain', id, '.system_generated/logs/transcript_full.jsonl')
  let step = 0
  const steps = (id: string, ...rows: object[]) => {
    fs.mkdirSync(path.dirname(journal(id)), { recursive: true })
    const at = () => new Date(Date.UTC(2026, 11, 19, 10, 0, step)).toISOString()
    fs.appendFileSync(
      journal(id),
      rows.map((row, i) => JSON.stringify({ step_index: i, status: 'DONE', created_at: at(), ...row }) + '\n').join(''),
    )
    step++
  }
  const from = (parent: string, task: string) => ({
    type: 'SYSTEM_MESSAGE',
    source: 'SYSTEM',
    content: `<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=${parent} priority=HIGH content=${task}`,
  })
  const said = (model: string, content: string) => ({ type: 'PLANNER_RESPONSE', source: 'MODEL', model, content })
  /** One model response; several calls in it start their children at once. */
  const invoke = (model: string, ...calls: Array<[type: string, prompt: string]>) => ({
    type: 'PLANNER_RESPONSE',
    source: 'MODEL',
    model,
    tool_calls: calls.map(([type, prompt]) => ({
      name: 'invoke_subagent',
      args: { TypeName: type, Role: type, Prompt: prompt },
    })),
  })
  const created = (child: string) => ({
    type: 'INVOKE_SUBAGENT',
    source: 'MODEL',
    content: 'Created the following subagent:\n' + JSON.stringify({ conversationId: child }),
  })
  steps(
    main,
    { type: 'USER_INPUT', source: 'USER', content: 'Read the README and write a summary' },
    ...(together
      ? [
          invoke('gemini-4-neon-high', ['reader', 'Read the README'], ['writer', 'Write the summary']),
          created(reader),
          created(writer),
        ]
      : [
          invoke('gemini-4-neon-high', ['reader', 'Read the README']),
          created(reader),
          invoke('gemini-4-neon-high', ['writer', 'Write the summary']),
          created(writer),
        ]),
  )
  steps(reader, from(main, 'Read the README'), said('gemini-4-flash', 'Intro, Usage.'))
  steps(
    writer,
    from(main, 'Write the summary'),
    invoke('gemini-4-neon-high', ['nested', 'Check the wording']),
    created(nested),
    said('gemini-4-neon-high', 'Written.'),
  )
  steps(nested, from(writer, 'Check the wording'), said('gemini-4-flash', 'Fine.'))

  const output = path.join(dir, 'project', main + '.jsonl')
  fs.mkdirSync(path.dirname(output))
  const owner = { nativeId: main, transcript: new AntigravityTranscript(journal(main), output, main, () => {}) }
  owner.transcript.drain()
  const session = { engine: 'antigravity' } as PtySession
  const spawn = (parent: string, call: string, type: string, child: string) => {
    const toolCall = { id: call, name: 'invoke_subagent', args: { TypeName: type, Role: type, Prompt: type } }
    observeAntigravitySubagents(
      session,
      'PreToolUse',
      { conversationId: parent, toolCall },
      { decision: 'auto_approve' },
    )
    const result = 'Created the following subagent:\n' + JSON.stringify({ conversationId: child })
    observeAntigravitySubagents(session, 'PostToolUse', { conversationId: parent, toolCall, result }, {})
  }
  const hook = (child: string, event: string, extra: object = {}) =>
    observeAntigravityChild(session, { conversationId: child, ...extra }, owner, event)
  const done = { terminationReason: 'NO_TOOL_CALL', fullyIdle: true }

  spawn(main, 'call-reader', 'reader', reader)
  spawn(main, 'call-writer', 'writer', writer)
  hook(reader, 'PreInvocation')
  hook(writer, 'PreInvocation')
  hook(reader, 'Stop', done)
  spawn(writer, 'call-nested', 'nested', nested)
  hook(nested, 'PreInvocation')
  // The user's Stop ends the running children at every depth, each in its parent's journal.
  if (stop) interruptChildren(session, owner)
  hook(nested, 'Stop', done)
  hook(writer, 'Stop', done)
  for (let i = 0; i < 5; i++) await setImmediate()
  return (await agentTree(output, path.join(dir, 'project', main, 'subagents'))).rows
}

const models = { reader: 'gemini-4-flash', writer: 'gemini-4-neon-high', nested: 'gemini-4-flash' }

it('Antigravity: two children with distinct tasks and a nested call form the same tree as agy reported', async () => {
  expect(await run(false)).toEqual(expectedTree(models))
})

it('Antigravity: Stop ends the nested child too, and nothing is left running', async () => {
  const stopped = expectedTree(models).map((row) => (row.type === 'reader' ? row : { ...row, state: 'stopped' }))
  expect(await run(true)).toEqual(stopped)
})

it('Antigravity: two children started by one response each keep their own call and task', async () => {
  expect(await run(false, true)).toEqual(expectedTree(models))
})
