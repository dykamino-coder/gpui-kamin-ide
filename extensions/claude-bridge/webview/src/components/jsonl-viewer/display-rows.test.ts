import { describe, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import type { Submission } from '../../signals/submissions'
import { getRenderModel, type RenderModel } from './derived-cache'
import { displayRows } from './display-rows'
import { foldTurnSteps } from './turn-steps'
import { mergeSubmissionRows, pendingSubmissionRows } from '../../signals/submission-rows'

const stream = (id: string, text: string): JsonlEntryData => ({
  type: 'assistant', uuid: id, __streaming: true,
  message: { role: 'assistant', id, content: [{ type: 'text', text }] },
})
const prompt: JsonlEntryData = { type: 'user', uuid: 'p', message: { role: 'user', content: 'hello' } }
const status: JsonlEntryData = { type: 'system', uuid: 'sys', content: 'status' }
const tool: JsonlEntryData = { type: 'tool_group', uuid: 'tools', _groupEntries: [] }
const boundary = {}
const queued: Submission[] = [{ id: 'next', state: 'queued', text: 'next', timestamp: '2026-12-14T09:00:00Z' }]
const modelFor = (visibleMerged: JsonlEntryData[]): RenderModel => ({
  visibleMerged, merged: visibleMerged, ver: 'v', toolResults: undefined,
})

describe('display rows during streaming', () => {
  it('folds live thoughts and concurrent calls before final replay and keeps following prose', () => {
    const source = [prompt, stream('a', 'Opening')]
    const model = modelFor(source)
    let view = displayRows(model, source, undefined, true, boundary)
    const update = (content: unknown[]) => {
      source[1] = { ...stream('a', ''), message: { id: 'a', role: 'assistant', content } } as JsonlEntryData
      view = displayRows(model, source, undefined, true, boundary, view)
    }
    const thoughts = [{ type: 'thinking', thinking: 'one' }, { type: 'thinking', thinking: 'two' }]
    update(thoughts)
    expect(view.rows.map(r => r.type)).toEqual(['user', 'turn_steps'])
    const calls = [1, 2].map(id => ({ type: 'tool_use', id: String(id), name: 'Bash', input: { command: 'echo example' } }))
    update([...thoughts, ...calls])
    expect(view.rows.map(r => r.type)).toEqual(['user', 'turn_steps'])
    expect([...view.folds.values()][0]?._turnSteps).toMatchObject({ running: true, current: 'Bash', steps: 4 })
    update([...thoughts, ...calls, { type: 'text', text: 'Result' }])
    expect(view.rows.map(r => r.type)).toEqual(['user', 'turn_steps', 'assistant'])
    expect(view.rows.at(-1)?.message?.content).toEqual([{ type: 'text', text: 'Result' }])
    update([{ type: 'text', text: 'Answer' }])
    expect(view.rows.map(r => r.type)).toEqual(['user', 'assistant'])
  })

  it('moves only system lines out of steps and back in the same live and settled views', () => {
    const source = [prompt, tool, status, { ...tool, uuid: 'next' }]
    const model = modelFor(source)
    for (const working of [false, true]) {
      const folded = displayRows(model, source, undefined, working, boundary)
      expect(folded.rows.map(r => r.type)).toEqual(['user', 'turn_steps'])
      const shown = displayRows(model, source, undefined, working, { showSystemLines: true }, folded)
      expect(shown.rows.map(r => r.type)).toEqual(['user', 'turn_steps', 'system', 'turn_steps'])
      expect(shown.rows[2]).toBe(status)
      expect([...shown.folds.values()].map(f => f._turnSteps.running)).toEqual([false, working])
      expect(shown.ver).not.toBe(folded.ver)
      const hidden = displayRows(model, source, undefined, working, boundary, shown)
      expect(hidden.rows).toEqual(folded.rows)
      expect(hidden.folds.size).toBe(1)
    }
  })

  it('matches a fresh projection with two streams and a queue', () => {
    const source = [prompt, status, tool, stream('a', 'start'), stream('b', 'start')]
    const model = modelFor(source)
    const view = displayRows(model, source, queued, true, boundary)
    expect(view.folds.size).toBe(1)
    for (let i = 0; i < 10; i++) {
      const id = i % 2 ? 'a' : 'b'
      source[i % 2 ? 3 : 4] = stream(id, String(i))
      const next = displayRows(model, source, queued, true, boundary, view)
      const all = mergeSubmissionRows(source, pendingSubmissionRows(source, queued))
      const fresh = foldTurnSteps(all, { working: true })
      expect(next).toBe(view)
      expect(next.rows).toEqual(fresh.rows)
      expect(next.rows.at(-1)?.submissionId).toBe('next')
    }
  })

  it('reuses the full projection through a real render-model delta and replaces it on commit', () => {
    const entries = [prompt, stream('a', 'one')]
    const model = getRenderModel('display-test', entries, [], 0, 1)
    const view = displayRows(model, entries, undefined, true, boundary)
    expect(view.rows).toBe(model.visibleMerged)
    const grown = [prompt, stream('a', 'two')]
    const delta = getRenderModel('display-test', grown, [], 0, 1)
    expect(displayRows(delta, grown, undefined, true, boundary, view)).toBe(view)
    expect(view.rows.at(-1)).toBe(grown[1])
    const final = [prompt, { ...stream('a', 'done'), parentUuid: 'p', __streaming: undefined }]
    const saved = getRenderModel('display-test', final, [], 0, 2)
    const done = displayRows(saved, final, undefined, false, boundary, view)
    expect(done).not.toBe(view)
    expect(done.rows.at(-1)?.message?.content).toEqual([{ type: 'text', text: 'done' }])
  })

  it('refreshes the answer even when more than 64 bookkeeping entries follow it', () => {
    const tail = Array.from({ length: 100 }, (_, i) => ({ type: 'ai-title', uuid: 'title-' + i }))
    const entries = [prompt, stream('buried', 'before'), ...tail]
    const model = getRenderModel('behind-bookkeeping', entries, [], 0, 1)
    const view = displayRows(model, entries, queued, true, boundary)
    const grown = [prompt, stream('buried', 'after'), ...tail]
    const delta = getRenderModel('behind-bookkeeping', grown, [], 0, 1)
    const updated = displayRows(delta, grown, queued, true, boundary, view)
    expect(updated.rows.find(row => row.uuid === 'buried')).toBe(grown[1])
    expect(delta.merged.find(row => row.uuid === 'buried')).toBe(grown[1])
    expect(updated).toBe(view)
  })

  it('invalidates for receipts, working state and boundary data', () => {
    const source = [prompt, status, tool, stream('a', 'start')]
    const model = modelFor(source)
    const view = displayRows(model, source, undefined, true, boundary)
    expect(displayRows(model, source, queued, true, boundary, view).hasPending).toBe(true)
    expect(displayRows(model, source, undefined, false, boundary, view)).not.toBe(view)
    expect(displayRows(model, source, undefined, true, { ...boundary, seen: new Set() }, view)).not.toBe(view)
  })

  it('does not touch settled history during a delta even with a hidden line and a fold', () => {
    let reads = 0
    const source = new Proxy([prompt, status, tool, stream('a', 'start')], {
      get(target, key, receiver) {
        if (key === '0' || key === '1' || key === '2') reads++
        return Reflect.get(target, key, receiver)
      },
    })
    const model = modelFor(source)
    const view = displayRows(model, source, queued, true, boundary)
    reads = 0
    source[3] = stream('a', 'updated')
    const next = displayRows(model, source, queued, true, boundary, view)
    expect(next.rows.at(-2)).toBe(source[3])
    expect(reads).toBe(0)
  })
})
