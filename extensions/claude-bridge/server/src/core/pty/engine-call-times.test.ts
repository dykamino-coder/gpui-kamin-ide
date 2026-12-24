// A question the person answers after ten minutes, as each engine reports it,
// through its own reader. The page's worked-time test (turn-steps-engines.test.ts)
// folds these very rows. BRIDGE_UPDATE_ENGINE_TURNS=1 rewrites the file.
import { project, stepLine } from './antigravity-test-env.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CodexEventNormalizer } from '../codex/normalize'
import { CodexTranscriptProjector } from '../codex/transcript'

const QUESTIONS = path.resolve(
  __dirname,
  '../../../../webview/src/components/jsonl-viewer/__fixtures__/engine-questions.json',
)
const START = Date.UTC(2026, 11, 1)
const ms = (s: number) => START + s * 1000
const iso = (s: number) => new Date(ms(s)).toISOString()

type Item = Record<string, unknown> & { type: string; id: string }
/** Rows of the items; `from` and `to` are seconds, an absent one is not reported. */
function codex(items: Array<{ item: Item; from?: number; to?: number }>) {
  const normalizer = new CodexEventNormalizer(() => ms(999))
  const projector = new CodexTranscriptProjector()
  const at = { threadId: 't', turnId: 'u' }
  const starts = items.map(({ item, from }) => ({ method: 'item/started', item, s: from, key: 'startedAtMs' }))
  const ends = items.map(({ item, to }) => ({ method: 'item/completed', item, s: to, key: 'completedAtMs' }))
  return [...starts.filter((e) => e.s !== undefined), ...ends]
    .sort((a, b) => (a.s ?? 0) - (b.s ?? 0))
    .flatMap(({ method, item, s, key }) =>
      normalizer.normalize(method, { ...at, item, ...(s === undefined ? {} : { [key]: ms(s) }) }),
    )
    .flatMap((event) => projector.project(event))
}
const call = (id: string, tool = 'Bash', extra = {}) => ({
  type: 'mcpToolCall',
  id,
  server: 'bridge',
  tool,
  status: 'completed',
  arguments: {},
  result: { content: [{ type: 'text', text: 'ok' }] },
  ...extra,
})
const times = (rows: Array<{ uuid?: string; timestamp?: string }>) =>
  Object.fromEntries(rows.map((row) => [row.uuid, (Date.parse(row.timestamp!) - START) / 1000]))

describe('a ChatGPT call begins when codex started it', () => {
  it.each([
    ['a Bridge tool', call('x')],
    ['a file change', { type: 'fileChange', id: 'x', changes: [], status: 'completed' }],
    ['a web search', { type: 'webSearch', id: 'x', query: 'q' }],
    ['an agent message', { type: 'collabAgentToolCall', id: 'x', tool: 'wait', status: 'completed' }],
  ])('%s', (_name, item) => {
    expect(times(codex([{ item, from: 2, to: 9 }]))).toEqual({ 'x:tool_use': 2, 'x:tool_result': 9 })
  })

  it('takes its duration when the start was not seen', () => {
    expect(times(codex([{ item: call('x', 'Bash', { durationMs: 4000 }), to: 9 }]))).toEqual({
      'x:tool_use': 5,
      'x:tool_result': 9,
    })
  })

  it('keeps one time for history read back without times', () => {
    expect(times(codex([{ item: call('x', 'Bash', { durationMs: 4000 }) }]))).toEqual({
      'x:tool_use': 999,
      'x:tool_result': 999,
    })
  })

  it('keeps each call with its own result when calls overlap, in the order they ended', () => {
    const rows = codex([
      { item: call('slow'), from: 1, to: 9 },
      { item: call('fast'), from: 2, to: 3 },
    ])
    expect(rows.map((row) => row.uuid)).toEqual([
      'fast:tool_use',
      'fast:tool_result',
      'slow:tool_use',
      'slow:tool_result',
    ])
    expect(rows.map((row) => row.parentUuid)).toEqual([null, ...rows.slice(0, -1).map((row) => row.uuid)])
    expect(times(rows)).toMatchObject({ 'slow:tool_use': 1, 'slow:tool_result': 9, 'fast:tool_use': 2 })
  })
})

const antigravity = (header: string) =>
  project(
    stepLine('USER_INPUT', { step_index: 0, source: 'USER', content: 'Pick one.', created_at: iso(0) }) +
      stepLine('PLANNER_RESPONSE', {
        step_index: 1,
        thinking: 'The colour is theirs to pick.',
        tool_calls: [{ name: 'mcp_bridge_interactive_AskUserQuestion', args: {} }],
        created_at: iso(2),
      }) +
      stepLine('GENERIC', { step_index: 2, content: `${header}Blue`, created_at: iso(2) }) +
      stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'Blue it is.', created_at: iso(605) }),
  ).rows

describe('an Antigravity result', () => {
  it.each([
    ['ends when its tool completed', `Created At: ${iso(2)}\nCompleted At: ${iso(602)}\n`, 602],
    ['keeps the time of its step without an end', `Created At: ${iso(2)}\n`, 2],
    ['keeps the time of its step when the end is not a time', 'Completed At: soon\n', 2],
  ])('%s', (_name, header, seconds) => {
    const done = antigravity(header)[2]
    expect(done.message.content[0].content).toBe('Blue')
    expect(done.timestamp).toBe(iso(seconds))
  })
})

it('keeps the question turns the page folds equal to what the readers write', () => {
  const shapes = {
    codex: codex([
      { item: { type: 'userMessage', id: 'p', content: [{ type: 'text', text: 'Pick one.' }] }, to: 0 },
      { item: { type: 'reasoning', id: 'r', summary: ['The colour is theirs to pick.'] }, from: 1, to: 2 },
      { item: call('q', 'AskUserQuestion'), from: 2, to: 602 },
      { item: { type: 'agentMessage', id: 'a', text: 'Blue it is.' }, to: 605 },
    ]),
    antigravity: antigravity(`Created At: ${iso(2)}\nCompleted At: ${iso(602)}\n`),
  }
  const text = `${JSON.stringify(shapes, null, 1)}\n`
  if (process.env.BRIDGE_UPDATE_ENGINE_TURNS === '1') fs.writeFileSync(QUESTIONS, text)
  expect(JSON.parse(fs.readFileSync(QUESTIONS, 'utf8'))).toEqual(JSON.parse(text))
})
