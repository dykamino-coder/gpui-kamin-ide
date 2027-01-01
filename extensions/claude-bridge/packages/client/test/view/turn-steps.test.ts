import { describe, expect, it } from 'vitest'
import { foldTurnSteps, isTurnSteps, workedText, type TurnStepsEntry, type ChatRow } from '../../chat-view.js'

const at = (s: number): string => new Date(Date.UTC(2026, 11, 10, 12, 0, s)).toISOString()

const prompt = (id: string, s: number, text = 'do it'): ChatRow => ({
  type: 'user', uuid: id, timestamp: at(s), message: { role: 'user', content: text },
})
const tools = (id: string, s: number, name = 'Read', input: unknown = { file_path: `src/${id}.ts` }): ChatRow => {
  const call: ChatRow = {
    type: 'assistant', uuid: `${id}-call`, timestamp: at(s),
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${id}`, name, input }] },
  }
  const result: ChatRow = {
    type: 'user', uuid: `${id}-result`, timestamp: at(s + 1),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: 'ok' }] },
  }
  return { type: 'tool_group', uuid: `tool-group-${id}`, timestamp: at(s), _groupEntries: [call, result] }
}
const say = (id: string, s: number, text: string): ChatRow => ({
  type: 'assistant', uuid: id, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'text', text }] },
})
const think = (id: string, s: number): ChatRow => ({
  type: 'assistant', uuid: id, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }] },
})
const keys = (rows: ChatRow[]): string[] => rows.map((r) => (isTurnSteps(r) ? `[${r._stepEntries.map((s) => s.uuid).join(',')}]` : String(r.uuid)))

describe('turn steps fold', () => {
  it('keeps generated media visible when the assistant follows up with another tool', () => {
    for (const type of ['image', 'attachment'] as const) {
      const image: ChatRow = { type: 'assistant', uuid: 'image', timestamp: at(4),
        message: { role: 'assistant', content: [{ type }] } }
      const rows = [prompt('p', 0), tools('generate', 1, 'Agent'), image, tools('verify', 5), say('answer', 7, 'Done')]
      const folded = foldTurnSteps(rows, { working: false })
      expect(keys(folded.rows)).toEqual(['p', '[tool-group-generate]', 'image', '[tool-group-verify]', 'answer'])
      expect(foldTurnSteps(rows.slice(0, -1), { working: true }).rows).toContain(image)
    }
  })

  it('keeps intermediate prose visible and folds calls with their worked time', () => {
    const rows = [prompt('p', 0), say('n1', 2, 'Looking.'), tools('a', 3), tools('b', 10), say('ans', 192, 'Done.')]
    const { rows: out } = foldTurnSteps(rows, { working: false })
    expect(keys(out)).toEqual(['p', 'n1', '[tool-group-a,tool-group-b]', 'ans'])
    const fold = out[2] as TurnStepsEntry
    expect(fold._turnSteps).toMatchObject({ steps: 2, failed: 0, running: false, startMs: Date.parse(at(2)), endMs: Date.parse(at(192)) })
    expect(workedText(fold._turnSteps.endMs! - fold._turnSteps.startMs!)).toBe('3 min 10 s')
  })

  it('keeps a question and a finished compaction visible and folds errors in service order', () => {
    const ask = tools('q', 5, 'AskUserQuestion', { questions: [] })
    const error: ChatRow = { type: 'system', subtype: 'api_error', uuid: 'err', timestamp: at(20) } as ChatRow
    const compact: ChatRow = { type: 'system', subtype: 'compact_boundary', uuid: 'cb', timestamp: at(30) } as ChatRow
    const rows = [prompt('p', 0), tools('a', 1), ask, tools('b', 6), error, compact, tools('c', 31), say('ans', 40, 'ok')]
    expect(keys(foldTurnSteps(rows, { working: false }).rows)).toEqual(
      ['p', '[tool-group-a]', 'tool-group-q', '[tool-group-b,err]', 'cb', '[tool-group-c]', 'ans'],
    )
  })

  it('counts failed calls and names the current step of a running turn', () => {
    const rows = [prompt('old', 0), tools('x', 1), say('a0', 2, 'first'), prompt('p', 10), tools('a', 11), tools('b', 12, 'Bash', { command: 'npm test\nmore' })]
    const results = new Map([['t-a', { isError: true }]])
    const { rows: out } = foldTurnSteps(rows, { working: true, toolResults: results })
    const [first, live] = out.filter(isTurnSteps)
    expect(first!._turnSteps.running).toBe(false)
    expect(live!._turnSteps).toMatchObject({ running: true, steps: 2, failed: 1, current: 'Bash' })
    // Progress prose stays visible even while the turn is running.
    const more = foldTurnSteps([...rows, say('note', 13, 'Now step 3.')], { working: true }).rows
    expect(keys(more).slice(-2)).toEqual(['[tool-group-a,tool-group-b]', 'note'])
    // When the turn ends the same note is the answer and stands alone.
    expect(keys(foldTurnSteps([...rows, say('note', 13, 'Done.')], { working: false }).rows).slice(-2)).toEqual(['[tool-group-a,tool-group-b]', 'note'])
  })

  it('folds a turn continued after a compaction, timed from its first engine row', () => {
    const summary: ChatRow = { type: 'user', uuid: 'sum', isCompactSummary: true, timestamp: at(0), message: { role: 'user', content: 'summary' } }
    const out = foldTurnSteps([summary, tools('a', 10), tools('b', 20), say('x', 70, 'hi')], { working: false }).rows
    expect(keys(out)).toEqual(['[sum,tool-group-a,tool-group-b]', 'x'])
    expect((out[0] as TurnStepsEntry)._turnSteps).toMatchObject({ startMs: Date.parse(at(10)), endMs: Date.parse(at(70)) })
  })

  it('leaves the streaming row alone, and returns the same array when nothing folds', () => {
    const rows = [prompt('p', 0), say('x', 2, 'hi')]
    expect(foldTurnSteps(rows, { working: false }).rows).toBe(rows)
    const stub: ChatRow = { ...say('s', 5, 'partial'), __streaming: true }
    const out = foldTurnSteps([prompt('p', 0), tools('a', 1), stub, tools('b', 6)], { working: true }).rows
    expect(keys(out)).toEqual(['p', '[tool-group-a]', 's', '[tool-group-b]'])
  })

  it('reuses the previous row object while its steps are unchanged', () => {
    const rows = [prompt('p', 0), tools('a', 1), say('ans', 2, 'ok')]
    const first = foldTurnSteps(rows, { working: false })
    const again = foldTurnSteps(rows, { working: false, previous: first.folds })
    expect(again.rows[1]).toBe(first.rows[1])
  })

  it('ends the worked time at the agent\'s last row, not at a command typed after the answer', () => {
    const command: ChatRow = {
      type: 'user', uuid: 'cmd', timestamp: at(90), isMeta: true,
      message: { role: 'user', content: '<command-name>/compact</command-name>' },
    }
    const folds = foldTurnSteps([prompt('p', 0), tools('a', 1), say('ans', 36, 'DONE'), command], { working: false }).rows.filter(isTurnSteps)
    expect(folds.at(-1)!._turnSteps.endMs).toBe(Date.parse(at(36)))
    expect(folds.reduce((sum, fold) => sum + fold._turnSteps.endMs! - fold._turnSteps.startMs!, 0)).toBe(35_000)
  })

  it('leaves a running turn of prose alone: only a turn with tool calls has steps', () => {
    const rows = [prompt('p', 0), ...Array.from({ length: 50 }, (_, k) => say(`r${k}`, k + 1, `Record ${k}`))]
    expect(foldTurnSteps(rows, { working: true }).rows).toBe(rows)
    expect(foldTurnSteps(rows.slice(1), { working: true }).rows).toEqual(rows.slice(1))
  })

  it('folds the thinking of a turn without tool calls, live while it runs, and keeps its prose out', () => {
    const rows = [prompt('p', 0), think('t1', 3), say('n', 4, 'Let me see.'), think('t2', 9), say('ans', 20, 'Answer.')]
    const done = foldTurnSteps(rows, { working: false }).rows
    expect(keys(done)).toEqual(['p', '[t1]', 'n', '[t2]', 'ans'])
    expect((done[1] as TurnStepsEntry)._turnSteps).toMatchObject({ steps: 1, running: false, startMs: Date.parse(at(3)), endMs: Date.parse(at(3)) })
    expect((done[3] as TurnStepsEntry)._turnSteps).toMatchObject({ startMs: Date.parse(at(3)), endMs: Date.parse(at(20)) })
    const live = foldTurnSteps(rows.slice(0, 2), { working: true }).rows
    expect(keys(live)).toEqual(['p', '[t1]'])
    expect((live[1] as TurnStepsEntry)._turnSteps).toMatchObject({ running: true, current: 'thinking' })
    // The answer that follows the thinking is never folded, running or not.
    expect(keys(foldTurnSteps(rows.slice(0, 3), { working: true }).rows)).toEqual(['p', '[t1]', 'n'])
  })

  it('uses the engine clock even when the prompt has no timestamp', () => {
    const p = prompt('p', 0)
    delete p.timestamp
    const fold = foldTurnSteps([p, tools('a', 1), say('ans', 2, 'ok')], { working: false }).rows[1] as TurnStepsEntry
    expect(fold._turnSteps.startMs).toBe(Date.parse(at(1)))
  })
})

describe('a message sent after notices of no turn', () => {
  const notice: ChatRow = { type: 'system', subtype: 'informational', uuid: 'cleared', timestamp: at(0), content: 'Cleared' }
  const sent: ChatRow = { ...prompt('sent', 1), submissionId: 'sent' }
  const live = (rows: ChatRow[]) => foldTurnSteps(rows, { working: true }).rows.filter(isTurnSteps).map((fold) => fold._turnSteps.running)

  it('is what the agent works on: the status does not go up to the notices of `/clear`', () => {
    expect(live([notice, sent])).toEqual([false])
  })

  it('waits behind a turn that is going on, also one that has only notices yet', () => {
    expect(live([prompt('p', 0), notice, sent])).toEqual([true])
    expect(live([think('thought', 0), sent])).toEqual([true])
    expect(live([notice])).toEqual([true])
  })
})
