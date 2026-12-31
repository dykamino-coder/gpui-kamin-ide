import { expect, it } from 'vitest'
import { displayRows, growAnswer, renewStubs, type DisplayRows, isTurnSteps, RenderModels, type ChatRow } from '../../chat-view.js'

const models = new RenderModels()
const getRenderModel = models.get.bind(models)

const at = (s: number) => new Date(Date.UTC(2026, 11, 22, 12, 0, s)).toISOString()
let last: string | undefined
const row = (type: string, uuid: string, s: number, content: unknown, id?: string): ChatRow => {
  const entry = { type, uuid, parentUuid: last, timestamp: at(s), message: { role: type, content, ...(id ? { id } : {}) } }
  last = uuid
  return entry as ChatRow
}
const result = (uuid: string, s: number, call: string, is_error = false) =>
  row('user', uuid, s, [{ type: 'tool_result', tool_use_id: call, content: 'x', is_error }])

/** One message written as three records, as Claude writes it, then a lone call. */
const turn = (n: number) => [
  row('user', `p${n}`, n * 10, `Prompt ${n}`),
  row('assistant', `th${n}`, n * 10 + 1, [{ type: 'thinking', thinking: 'Look' }], `m${n}`),
  row('assistant', `tx${n}`, n * 10 + 2, [{ type: 'text', text: 'Reading' }], `m${n}`),
  row('assistant', `c${n}`, n * 10 + 3, [{ type: 'tool_use', id: `t${n}`, name: 'Read', input: {} }], `m${n}`),
  result(`r${n}`, n * 10 + 4, `t${n}`),
  row('assistant', `d${n}`, n * 10 + 5, [{ type: 'tool_use', id: `u${n}`, name: 'Bash', input: {} }], `n${n}`),
]

function viewer(tab: string) {
  let shown: DisplayRows | undefined
  let version = 0
  return (rows: ChatRow[]) => {
    const model = getRenderModel(tab, rows, [], 0, ++version)
    shown = displayRows(model, rows, undefined, true, {}, shown)
    return shown.rows
  }
}

it('keeps every row of the finished turns when a new record arrives', () => {
  last = undefined
  const show = viewer('settled')
  const rows = [...turn(0), ...turn(1), ...turn(2)]
  const before = show(rows)
  const after = show([...rows, result('r-new', 40, 'u2')])
  const finished = before.findIndex((entry) => entry.uuid === 'p2')
  expect(before.slice(0, finished).filter(isTurnSteps).length).toBeGreaterThan(2)
  for (let i = 0; i < finished; i++) expect(after[i]).toBe(before[i])
})

it('counts a failure that arrives for a finished turn', () => {
  last = undefined
  const show = viewer('late')
  const rows = [...turn(0), ...turn(1)]
  const failed = (shown: ChatRow[]) => shown.filter(isTurnSteps).map((fold) => fold._turnSteps.failed)
  expect(failed(show(rows)).every((count) => count === 0)).toBe(true)
  const late = failed(show([...rows, result('r-late', 50, 'u0', true)]))
  expect(late.reduce((sum, count) => sum + count, 0)).toBe(1)
  expect(late.indexOf(1)).toBeLessThan(late.length / 2)
})

it('projects the same captions for live and saved prose, updating parts without refolding the chat', () => {
  const models = new RenderModels()
  const text = (text: string) => ({ type: 'text', text })
  const reply = (tail: string, live: boolean): ChatRow => ({
    type: 'assistant', uuid: live ? 'stream-answer' : 'saved',
    ...(live ? { __streaming: true, __streamingActiveBlock: 1 } : {}),
    message: { id: 'answer', role: 'assistant', content: [text('First'), text(tail)] },
  })
  const view = (answer: ChatRow, version: number, previous?: DisplayRows) => {
    const entries = [answer]
    return displayRows(models.get('parts', entries, [], 0, version), entries, undefined, true, {}, previous)
  }
  const start = view(reply('S', true), 1)
  expect(start.rows.map(row => row.__streamingActiveBlock)).toEqual([undefined, 0])
  const grown = view(reply('Second', true), 1, start)
  expect(grown).toBe(start)
  const saved = view(reply('Second', false), 2, grown)
  const parts = (view: DisplayRows) => view.rows.map(row => [row.uuid, row.message?.content])
  expect(parts(grown)).toEqual(parts(saved))
  expect(parts(saved)).toHaveLength(2)
})

it('redraws only the changed parts of a live answer until a new snapshot arrives', () => {
  const models = new RenderModels()
  const view = (entries: ChatRow[], previous?: DisplayRows) =>
    displayRows(models.get('deltas', entries, [], 0, 1), entries, undefined, true, {}, previous)
  const initial: ChatRow[] = [{
    type: 'assistant', uuid: 'stream-answer', __streaming: true, __streamingActiveBlock: 2,
    message: { id: 'answer', role: 'assistant', content: ['one', 'two', 'three'].map(text => ({ type: 'text', text })) },
  }]
  const frame = view(initial)
  const [first, middle, last] = frame.rows
  const append = (rows: ChatRow[], blockIdx: number) => {
    expect(growAnswer(rows, { msgId: 'answer', blockIdx, kind: 'text', appendText: '!' })).toBe(true)
    return renewStubs(rows, new Set(['answer']), 1000)!
  }
  const next = append(initial, 2)
  const live = view(next, frame)
  expect(live.rows[0]).toBe(first)
  expect(live.rows[1]).toBe(middle)
  expect(live.rows[2]).not.toBe(last)
  expect(live.rows[2]?.message?.content).toEqual([{ type: 'text', text: 'three!' }])
  const edited = append(append(next, 0), 2)
  const later = view(edited, live)
  expect(later.rows[0]?.message?.content).toEqual([{ type: 'text', text: 'one!' }])
  expect(later.rows[1]).toBe(middle)
  expect(later.rows[2]?.message?.content).toEqual([{ type: 'text', text: 'three!!' }])
  const snapshot = view([{ ...edited[0]!, __streamingActiveBlock: 1 }], later)
  expect(snapshot.rows[1]).not.toBe(middle)
  expect(snapshot.rows[1]?.__streamingActiveBlock).toBe(0)
})
