import { afterEach, expect, it } from 'vitest'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChildAgentIndex, MAX_CHILD_AGENTS, PROCESS_ENDED } from './child-agent-index'

// Every engine leaves a child as `subagents/agent-<id>.jsonl` (+ .meta.json) in
// the Claude transcript shape: Claude's CLI by itself, the Codex and
// Antigravity adapters by projection. Claude links a child through the call id
// in its meta; the adapters through the receipt's asyncAgentId.

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})

const SECRET = 'PROMPT-TEXT-NOT-FOR-THE-INDEX'
const line = (row: object) => JSON.stringify(row) + '\n'
const said = (model: string, at: string) =>
  line({ type: 'assistant', timestamp: at, message: { model, content: [{ type: 'text', text: SECRET }] } })
const spawn = (call: string, at: string) =>
  line({
    type: 'assistant',
    timestamp: at,
    // The call's label is kept (bounded); its prompt is not.
    message: {
      content: [{ type: 'tool_use', name: 'Agent', id: call, input: { description: 'label', prompt: SECRET } }],
    },
  })
const receipt = (call: string, extra: object, result?: object) =>
  line({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: call, content: SECRET, ...extra }] },
    ...(result && { toolUseResult: result }),
  })
const ended = (child: string, status: string, at: string) =>
  line({ type: 'system', subtype: 'task_notification', task_id: child, status, timestamp: at })

async function session() {
  const dir = await mkdtemp(join(tmpdir(), 'child-agent-index-'))
  dirs.push(dir)
  const agents = join(dir, 'subagents')
  await mkdir(agents)
  const child = async (id: string, meta: object, ...rows: string[]) => {
    await writeFile(join(agents, `agent-${id}.meta.json`), JSON.stringify(meta))
    await writeFile(join(agents, `agent-${id}.jsonl`), rows.join(''))
  }
  return { agents, child }
}

it('reads a launch model before any answer and retains it when rebuilding after a switch', async () => {
  const { agents, child } = await session()
  await child('stopped', {}, line({ type: 'system', subtype: 'session_started', model: 'gpt-6.3-astra' }))
  await child('native', { pickedEffortModel: 'claude-haiku-5-5' })
  for (const index of [new ChildAgentIndex(), new ChildAgentIndex()]) {
    await index.scan([agents])
    const records = index.take([{ call: 'spawn', child: 'stopped', status: 'stopped' }])!
    expect(records.find((r) => r.id === 'stopped')).toMatchObject({ state: 'stopped', model: 'gpt-6.3-astra' })
    expect(records.find((r) => r.id === 'native')?.model).toBe('claude-haiku-5-5')
  }
})

it('builds the tree at any depth for every engine, without holding what the agents said', async () => {
  const { agents, child } = await session()
  // Claude: a teammate whose blocking Agent call finished a nested child.
  await child(
    'a1',
    { agentType: 'general-purpose', toolUseId: 'toolu_1' },
    said('claude-haiku-5-5', '2026-12-16T10:00:00Z'),
    spawn('toolu_2', '2026-12-16T10:00:01Z'),
    receipt('toolu_2', {}, { agentId: 'a2', status: 'completed' }),
  )
  await child('a2', { agentType: 'Explore', toolUseId: 'toolu_2' }, said('claude-haiku-5-5', '2026-12-16T10:00:02Z'))
  // Codex / Antigravity: launches named by asyncAgentId and ended by a notification.
  await child(
    'c1',
    { engine: 'codex', agentType: 'default' },
    said('gpt-6.3-astra', '2026-12-16T10:01:00Z'),
    spawn('spawn-g', '2026-12-16T10:01:01Z'),
    receipt('spawn-g', { asyncAgentId: 'c2' }),
    ended('c2', 'completed', '2026-12-16T10:01:09Z'),
  )
  await child(
    'c2',
    { engine: 'antigravity', agentType: 'debugger' },
    said('gemini-4-neon-high', '2026-12-16T10:01:02Z'),
  )
  const index = new ChildAgentIndex()
  expect(await index.scan([agents])).toBe(true)
  const root = [
    { call: 'toolu_1', child: 'a1' },
    { call: 'spawn-c1', child: 'c1', status: 'stopped' as const, endedAt: '2026-12-16T10:02:00Z' },
  ]
  const records = index.take(root)!
  expect(records.map((r) => [r.id, r.parent])).toEqual([
    ['a1', null],
    ['c1', null],
    ['a2', 'a1'],
    ['c2', 'c1'],
  ])
  expect(records.find((r) => r.id === 'a1')).toMatchObject({
    call: 'toolu_1',
    type: 'general-purpose',
    model: 'claude-haiku-5-5',
    state: 'running',
    startedAt: '2026-12-16T10:00:00Z',
  })
  expect(records.find((r) => r.id === 'a2')).toMatchObject({ call: 'toolu_2', type: 'Explore', state: 'completed' })
  expect(records.find((r) => r.id === 'c1')).toMatchObject({
    state: 'stopped',
    endedAt: '2026-12-16T10:02:00Z',
    model: 'gpt-6.3-astra',
  })
  expect(records.find((r) => r.id === 'c2')).toMatchObject({
    call: 'spawn-g',
    type: 'debugger',
    state: 'completed',
    endedAt: '2026-12-16T10:01:09Z',
    model: 'gemini-4-neon-high',
  })
  expect(JSON.stringify(records)).not.toContain(SECRET)
  expect(index.take(root)).toBeUndefined()
  expect(index.take(root, true)).toEqual(records)
})

it('follows growth, and a new index (reconnect, restart) rebuilds the same records', async () => {
  const { agents, child } = await session()
  await child('p', { agentType: 'lead' }, said('m', '2026-12-16T09:00:00Z'))
  const index = new ChildAgentIndex()
  await index.scan([agents])
  index.take([])
  expect(await index.scan([agents])).toBe(false)
  await appendFile(
    join(agents, 'agent-p.jsonl'),
    spawn('k', '2026-12-16T09:00:01Z') + receipt('k', { asyncAgentId: 'q' }),
  )
  await child('q', { agentType: 'worker' }, said('m2', '2026-12-16T09:00:02Z'))
  expect(await index.scan([agents])).toBe(true)
  const live = index.take([])!
  expect(live.find((r) => r.id === 'q')).toMatchObject({ parent: 'p', state: 'running', model: 'm2' })
  await appendFile(join(agents, 'agent-p.jsonl'), ended('q', 'failed', '2026-12-16T09:00:05Z'))
  await index.scan([agents])
  const after = index.take([])!
  expect(after.find((r) => r.id === 'q')).toMatchObject({ state: 'failed', endedAt: '2026-12-16T09:00:05Z' })
  const rebuilt = new ChildAgentIndex()
  await rebuilt.scan([agents])
  expect(rebuilt.take([])).toEqual(after)
  // An unlinked child is reported as such, not as running.
  expect(after.find((r) => r.id === 'p')).toMatchObject({ parent: null, state: 'unknown' })
})

it(`keeps at most ${MAX_CHILD_AGENTS} journals, the newest, without rereading retired ones`, async () => {
  const { agents, child } = await session()
  const total = MAX_CHILD_AGENTS + 4
  for (let i = 0; i < total; i++) {
    const at = `2026-12-16T08:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`
    await child(`n${i}`, { agentType: 'w' }, said('m', at))
  }
  const index = new ChildAgentIndex()
  await index.scan([agents])
  const records = index.take([])!
  expect(records).toHaveLength(MAX_CHILD_AGENTS)
  expect(records.map((r) => r.id)).not.toContain('n0')
  expect(records.map((r) => r.id)).toContain(`n${total - 1}`)
  expect(await index.scan([agents])).toBe(false)
}, 60_000)

// INC-2026-0186: Reconnect resumes the chat in a new engine process; the agents
// the old one ran can never report again. One rule for every engine's layout.
it.each(['claude', 'codex', 'antigravity'])(
  '%s: a child left running by an earlier engine process ends with it, with the reason; a current one runs on',
  async (engine) => {
    const { agents, child } = await session()
    const meta = (call: string) => ({ engine, agentType: 'worker', toolUseId: call })
    await child('old', meta('toolu_old'), said('m', '2026-12-19T10:17:41Z'))
    await child('done', meta('toolu_done'), said('m', '2026-12-19T10:17:42Z'))
    await child('new', meta('toolu_new'), said('m', '2026-12-19T10:19:00Z'))
    const index = new ChildAgentIndex()
    index.processStartedAt = () => Date.parse('2026-12-19T10:18:20Z')
    await index.scan([agents])
    const root = [{ call: 'toolu_old' }, { call: 'toolu_done', status: 'completed' as const }, { call: 'toolu_new' }]
    const byId = Object.fromEntries(index.records(root).map((r) => [r.id, r]))
    expect(byId.old).toMatchObject({ state: 'stopped', endReason: PROCESS_ENDED })
    expect(byId.done).toMatchObject({ state: 'completed' })
    expect(byId.done?.endReason).toBeUndefined()
    expect(byId.new).toMatchObject({ state: 'running' })
    expect(byId.new?.endReason).toBeUndefined()
  },
)
