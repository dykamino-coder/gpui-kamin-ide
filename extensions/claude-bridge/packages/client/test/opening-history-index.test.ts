import { expect, it } from 'vitest'
import { ConversationCost } from '@kamin/bridge-contracts/conversation-cost'
import { TaskHistoryIndex } from '@kamin/bridge-contracts/task-history-index'
import { ToolUsageIndex } from '@kamin/bridge-contracts/tool-usage-index'
import { replayJsonlToRenderer } from '../host/chat-history-replay.js'
import type { ChatHistoryStore } from '../host/chat-history-store.js'
import { heldPage } from '../host/opening-history.js'
import { indexedOpening } from '../host/indexed-opening.js'
import { inputPrompts } from '../session/input-prompts.js'
import type { SentRecord } from '../session/sent-record.js'
import type { JsonlStatus } from '../session/transcript-status.js'
import { AgentReplays, createPlanReader, displayRows, RenderModels, type ChatRow } from '../chat-view.js'
import { mixedHistory } from './opening-mixed-fixture.js'

const full = mixedHistory()
const cost = new ConversationCost(() => 'anthropic')
const lists = new TaskHistoryIndex()
const tools = new ToolUsageIndex()
for (const row of full) {
  cost.accept(row)
  lists.add(row, [row._pos!, row._posEnd!])
  tools.add(row)
}
const index = {
  counts: [1200, 300], boundaries: [{ ts: full[3600]!.timestamp! }],
  toolUsage: tools.snapshot(), lists: lists.snapshot()!,
}

function draw(rows: SentRecord[], working: boolean) {
  const at = rows.findIndex(row => row.subtype === 'compact_boundary')
  const range = at < 0 ? [] : [{ from: at, to: rows.length }]
  const source = rows as ChatRow[]
  const model = new RenderModels().get('a', source, range, 0, 1)
  const display = displayRows(model, source, undefined, working, {})
  return { rows: display.rows, results: model.toolResults }
}

function agents(rows: SentRecord[], earlier: unknown[] = []) {
  const replay = new AgentReplays()
  const generation = replay.begin('a')
  replay.stage('a', earlier)
  replay.stage('a', rows)
  const { engineName: _, ...tree } = replay.finish('a', generation)!
  return tree
}

function replay(wholeCost: boolean) {
  const held = {
    tabId: 'a', host: { replayHandoff() {} }, batcher: { flushMain() {}, flushSubagent() {} },
    cachedSubagentEntries: new Map(), streams: { snapshot: () => [] },
    cachedJsonlStatus: { status: 'watching', replayComplete: true }, getChatEntries: () => full,
    lastSegmentIndex: index, lastCost: wholeCost ? cost.totals() : undefined,
  } as unknown as ChatHistoryStore
  const rows: SentRecord[] = []
  const status: JsonlStatus = { status: 'watching' }
  const order: string[] = []
  replayJsonlToRenderer.call(held, { opening: true, to: (channel, _id, data) => {
    order.push(channel)
    if (channel === 'jsonl-entries') rows.push(...data as SentRecord[])
    if (channel === 'jsonl-status') Object.assign(status, data)
  } })
  return { rows, order, status }
}

it('opens a mixed chat with the same folded rows, results, agents, tasks and input history', () => {
  const { rows, status, order } = replay(true)
  expect(rows).toHaveLength(204)
  expect(order.slice(0, 3)).toEqual(['jsonl-status', 'jsonl:boundaries-result', 'jsonl-entries'])
  expect(status.noUsageBefore).toBeUndefined()
  const expected = draw(full, false)
  const shown = draw(rows, false)
  expect(shown.rows.length).toBeGreaterThan(60)
  expect(shown.rows).toEqual(expected.rows.slice(-shown.rows.length))
  for (const [id, result] of shown.results!) expect(result).toEqual(expected.results!.get(id))
  const prior = agents(full)
  expect(prior.standaloneAgents.size).toBeGreaterThan(0)
  expect(agents(rows, status.earlierAgents)).toEqual(prior)
  const plan = createPlanReader().read({ rows: rows as ChatRow[], history: index.lists })
  expect(plan?.inProgress).toBe(1)
  expect(plan).toEqual(createPlanReader().read({ rows: full as ChatRow[] }))
  expect(inputPrompts(rows, status.earlierPrompts)).toEqual(inputPrompts(full))
  expect(inputPrompts(full, status.earlierPrompts)).toEqual(inputPrompts(full))
  expect(replay(false).rows).toHaveLength(full.length)
})

it('pages all the way to the first prompt without changing the completed turns', () => {
  const { rows, status } = replay(true)
  const expected = draw(full, false)
  const count = draw(rows, false).rows.length
  const history = inputPrompts(full)
  let loaded = rows
  while (loaded[0]!._pos) {
    const prior = heldPage(full, loaded[0]!._pos!, 400)
    expect(prior?.length).toBeGreaterThan(0)
    loaded = prior!.concat(loaded)
    expect(draw(loaded, false).rows.slice(-count)).toEqual(expected.rows.slice(-count))
    expect(inputPrompts(loaded, status.earlierPrompts)).toEqual(history)
  }
  expect(loaded).toEqual(full)
  expect(draw(loaded, false)).toEqual(expected)
})

it('keeps a background agent notice carried by another tool result', () => {
  const rows = full.slice()
  function receipt(i: number, content: string, extra = {}) {
    rows[i] = { ...rows[i]!, message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'call-' + (i - 1), content, ...extra },
    ] } }
  }
  receipt(14, 'Async agent launched', { asyncAgentId: 'background' })
  receipt(16, '<task-notification><task-id>background</task-id><status>failed</status></task-notification>')
  const expected = agents(rows)
  expect(expected.agentIdToAgent.get('background')?.status).toBe('error')
  const opening = indexedOpening(rows, index)!
  expect(agents(opening.recent, opening.agents)).toEqual(expected)
})

it('needs the latest permission observation for each session', () => {
  const rows = full.map(row => row.type === 'user'
    ? { ...row, sessionId: 'a', permissionMode: 'plan' } : row)
  expect(indexedOpening(rows, index)?.recent).toHaveLength(204)
  rows[0] = { ...rows[0]!, sessionId: 'b' }
  expect(indexedOpening(rows, index)).toBeUndefined()
})

it('keeps the unfinished turn and its later result', () => {
  const ongoing = full.slice(0, -2)
  const recent = indexedOpening(ongoing, index)!.recent
  for (const next of [[], full.slice(-2)]) {
    const view = draw([...recent, ...next], !next.length)
    const reference = draw([...ongoing, ...next], !next.length)
    expect(view.rows).toEqual(reference.rows.slice(-view.rows.length))
  }
})

it('falls back on missing evidence, ambiguous order, split answers and unpaired calls', () => {
  expect(indexedOpening(full, { ...index, left: [[0, 200]] })).toBeUndefined()
  expect(indexedOpening(full, { ...index, lists: undefined })).toBeUndefined()
  expect(indexedOpening(full, { ...index, lists: { end: 123 } })).toBeUndefined()
  for (const change of [
    { _ord: 1 }, { _pos: NaN }, { parentUuid: 'lost' }, { type: 'queue-operation' }, { permissionMode: 'custom' },
    { message: { ...full[5]!.message, id: full.at(-1)!.message!.id } },
    { message: { ...full[5]!.message, content: [{ type: 'tool_use', id: 'late', name: 'Read', input: {} }] } },
  ]) {
    const edited = full.slice()
    edited[5] = { ...full[5], ...change } as SentRecord
    expect(indexedOpening(edited, index)).toBeUndefined()
  }
})
