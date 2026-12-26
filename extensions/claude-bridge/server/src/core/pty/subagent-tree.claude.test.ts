import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentTree, expectedTree } from './subagent-tree.test-support'

// Claude's CLI writes the child-agent records itself: the Agent call and its
// receipt in the session's journal, and each child's side chain in
// `<session>/subagents/agent-<id>.jsonl` with its meta. Shapes as CLI 2.1.x
// writes them; Bridge converts nothing.

let dir: string | undefined
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

const line = (row: object) => JSON.stringify(row) + '\n'
const at = (s: number) => new Date(Date.UTC(2026, 11, 19, 10, 0, s)).toISOString()
type Spawn = [id: string, type: string, prompt: string, extra?: object]
/** One model response; several Agent blocks in it start their children at once. */
const calls = (model: string, ...spawns: Spawn[]) =>
  line({
    type: 'assistant',
    timestamp: at(1),
    message: {
      model,
      content: spawns.map(([id, type, prompt, extra]) => ({
        type: 'tool_use',
        name: 'Agent',
        id,
        input: { description: type, prompt, subagent_type: type, ...extra },
      })),
    },
  })
const blocking = (id: string, child: string, s: number) =>
  line({
    type: 'user',
    timestamp: at(s),
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'done' }] }] },
    toolUseResult: { status: 'completed', agentId: child, totalDurationMs: 1000 },
  })
const said = (model: string, text: string, s: number, agentId: string) =>
  line({
    type: 'assistant',
    isSidechain: true,
    agentId,
    timestamp: at(s),
    message: { model, content: [{ type: 'text', text }] },
  })

async function tree(together: boolean) {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tree-claude-')))
  const file = path.join(dir, 'session.jsonl')
  const agents = path.join(dir, 'session', 'subagents')
  fs.mkdirSync(agents, { recursive: true })
  const child = (id: string, meta: object, rows: string) => {
    fs.writeFileSync(path.join(agents, `agent-${id}.meta.json`), JSON.stringify(meta))
    fs.writeFileSync(path.join(agents, `agent-${id}.jsonl`), rows)
  }
  fs.writeFileSync(
    file,
    line({ type: 'user', timestamp: at(0), message: { content: 'Read the README and write a summary' } }) +
      (together
        ? calls('claude-opus-5-5', reader, writer)
        : calls('claude-opus-5-5', reader) + calls('claude-opus-5-5', writer)) +
      blocking('toolu_reader', 'a1', 5) +
      line({
        type: 'user',
        timestamp: at(2),
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_writer',
              content: [{ type: 'text', text: 'Async agent launched successfully.\nagentId: a2 (internal ID)' }],
            },
          ],
        },
        toolUseResult: { status: 'async_launched', agentId: 'a2' },
      }) +
      line({
        type: 'user',
        timestamp: at(9),
        message: {
          content:
            '<task-notification>\n<task-id>a2</task-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>',
        },
      }),
  )
  child('a1', { agentType: 'reader', toolUseId: 'toolu_reader' }, said('claude-haiku-5-5', 'Intro, Usage.', 3, 'a1'))
  child(
    'a2',
    { agentType: 'writer', toolUseId: 'toolu_writer' },
    said('claude-sonnet-5-5', 'Writing', 3, 'a2') +
      calls('claude-sonnet-5-5', ['toolu_nested', 'nested', 'Check the wording']) +
      blocking('toolu_nested', 'a3', 7),
  )
  child('a3', { agentType: 'nested', toolUseId: 'toolu_nested' }, said('claude-haiku-5-5', 'Fine.', 6, 'a3'))

  return (await agentTree(file, agents)).rows
}

const reader: Spawn = ['toolu_reader', 'reader', 'Read the README']
const writer: Spawn = ['toolu_writer', 'writer', 'Write the summary', { run_in_background: true }]
const expected = expectedTree({ reader: 'claude-haiku-5-5', writer: 'claude-sonnet-5-5', nested: 'claude-haiku-5-5' })

it('Claude: two children with distinct tasks and a nested call form the same tree as the CLI wrote', async () => {
  expect(await tree(false)).toEqual(expected)
})

it('Claude: two children started by one response each keep their own call and task', async () => {
  expect(await tree(true)).toEqual(expected)
})
