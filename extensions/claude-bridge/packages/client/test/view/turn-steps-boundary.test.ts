import { describe, expect, it } from 'vitest'
import { workedMs, foldTurnSteps, isTurnSteps, type TurnStepsEntry, type ChatRow } from '../../chat-view.js'

// Where a turn begins must not depend on which rows happen to be loaded: the
// record chain says which prompt a step answers, and the server's segment index
// identifies a turn cut by a compaction. Worked time uses engine records only.

const at = (s: number): string => new Date(Date.UTC(2026, 11, 10, 12, 0, s)).toISOString()

const prompt = (id: string, s: number, parent?: string): ChatRow => ({
  type: 'user', uuid: id, parentUuid: parent, timestamp: at(s), message: { role: 'user', content: 'do it' },
})
const tools = (id: string, s: number, parent: string): ChatRow => {
  const call: ChatRow = {
    type: 'assistant', uuid: `${id}-call`, parentUuid: parent, timestamp: at(s),
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${id}`, name: 'Read', input: { file_path: `src/${id}.ts` } }] },
  }
  const result: ChatRow = {
    type: 'user', uuid: `${id}-result`, parentUuid: call.uuid, timestamp: at(s + 1),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: 'ok' }] },
  }
  return { type: 'tool_group', uuid: `tool-group-${id}`, timestamp: at(s), _groupEntries: [call, result] }
}
const say = (id: string, s: number, parent: string, text: string): ChatRow => ({
  type: 'assistant', uuid: id, parentUuid: parent, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'text', text }] },
})
const folds = (rows: ChatRow[]): TurnStepsEntry[] => rows.filter(isTurnSteps)
const storeOf = (...uuids: string[]) => {
  const set = new Set(uuids)
  return (uuid: string) => set.has(uuid)
}

describe('turn boundary from the record chain', () => {
  it('never joins the steps of a turn whose prompt has not arrived to the turn before it', () => {
    // An older prompt (its answer still on its way); the later turn's prompt
    // `p2` is on a page that has not arrived, its steps have.
    const rows = [
      prompt('old', 0),
      tools('a', 2800, 'p2'),
      tools('b', 2810, 'a-result'),
      say('ans', 2860, 'b-result', 'FINISHED'),
    ]
    const known = storeOf('old', 'a-call', 'a-result', 'b-call', 'b-result', 'ans')
    const out = foldTurnSteps(rows, { working: false, known }).rows
    const [fold] = folds(out)
    expect(fold!._turnSteps.turn).not.toBe('old')
    // Timed from its own first step, not from the unrelated prompt 47 min earlier.
    expect(fold!._turnSteps.startMs).toBe(Date.parse(at(2800)))
    expect(fold!._turnSteps.endMs).toBe(Date.parse(at(2860)))
  })

  it('keeps one turn across a row the page does not draw but the store holds', () => {
    // `hidden` (a hook attachment, a hidden system line) sits in the chain.
    const rows = [prompt('p', 0), tools('a', 1, 'p'), tools('b', 5, 'hidden'), say('ans', 9, 'b-result', 'done')]
    const known = storeOf('p', 'a-call', 'a-result', 'hidden', 'b-call', 'b-result', 'ans')
    const [fold, ...rest] = folds(foldTurnSteps(rows, { working: false, known }).rows)
    expect(rest).toHaveLength(0)
    expect(fold!._stepEntries.map((s) => s.uuid)).toEqual(['tool-group-a', 'tool-group-b'])
    expect(fold!._turnSteps).toMatchObject({ turn: 'p', startMs: Date.parse(at(1)) })
  })

  it('marks only the last turn as running when the newest steps lack their prompt', () => {
    const rows = [prompt('p1', 0), tools('a', 1, 'p1'), say('a1', 3, 'a-result', 'ok'), tools('b', 60, 'p2')]
    const known = storeOf('p1', 'a-call', 'a-result', 'a1', 'b-call', 'b-result')
    const [first, live] = folds(foldTurnSteps(rows, { working: true, known }).rows)
    expect(first!._turnSteps).toMatchObject({ turn: 'p1', running: false })
    expect(live!._turnSteps).toMatchObject({ running: true, startMs: Date.parse(at(60)) })
  })
})

describe('turn cut by a compaction', () => {
  it('uses recorded engine work after compaction, excluding the earlier prompt idle', () => {
    const boundary = { type: 'system', subtype: 'compact_boundary', uuid: 'cb', timestamp: at(100) } as ChatRow
    const summary: ChatRow = {
      type: 'user', uuid: 'sum', parentUuid: 'cb', isCompactSummary: true, timestamp: at(100), message: { role: 'user', content: 'summary' },
    }
    const edit: ChatRow = {
      type: 'attachment', uuid: 'edit', parentUuid: 'a-result', timestamp: at(115),
      attachment: { type: 'edited_text_file', filename: 'example.ts' },
    }
    const rows = [boundary, summary, tools('a', 110, 'sum'), edit, tools('b', 120, 'edit'), say('x', 170, 'b-result', 'done')]
    const split = folds(foldTurnSteps(rows, { working: false }).rows)
    expect(split).toHaveLength(1)
    expect(split[0]!._turnSteps).toMatchObject({ startMs: Date.parse(at(110)), endMs: Date.parse(at(170)) })
    expect(split[0]!._stepEntries.map(row => row.uuid)).toEqual(['sum', 'tool-group-a', 'edit', 'tool-group-b'])
  })
})

it('combines adjacent folds without charging a missing page as work or changing the loaded key', () => {
  const a = tools('early', 1, 'a')
  const b = tools('late', 3001, 'b')
  const narrow = foldTurnSteps([b], { working: true })
  const joined = foldTurnSteps([a, b], { working: true, known: storeOf(), previous: narrow.folds })
  const [group] = folds(joined.rows)
  expect(joined.rows).toHaveLength(1)
  expect(group!.uuid).toBe(narrow.rows[0]!.uuid)
  expect(group!._stepEntries).toEqual([a, b])
  expect(group!._turnSteps).toMatchObject({ running: true, tools: 2, steps: 2 })
  expect(workedMs(group!._turnSteps, Date.parse(at(3005)))).toBe(5000)
  const split = foldTurnSteps([a, prompt('b', 3000), b], { working: false, previous: joined.folds })
  expect(split.rows.map(r => r.uuid)).toEqual(['steps-tool-group-early', 'b', group!.uuid])
  const loaded = foldTurnSteps([a, b], { working: false, known: storeOf('b'), previous: joined.folds })
  expect(loaded.rows[0]!.uuid).toBe(group!.uuid)
})
