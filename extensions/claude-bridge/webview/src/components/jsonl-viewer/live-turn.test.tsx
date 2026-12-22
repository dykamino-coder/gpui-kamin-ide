// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { buildToolResultMap } from '../../lib/tool-result-cache'
import { streamRetry } from '../../signals/stream-retry'
import { resetTurnStepsState } from '../../signals/turn-steps'
import { tabActivity } from '../../signals/ui'
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { displayRows } from './display-rows'
import { JsonlEntry } from './JsonlEntry'
import { liveTurn } from './live-turn'
import { LiveTurnLine, statusText } from './LiveTurnLine'

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  resetTurnStepsState()
  streamRetry.value = new Map()
  tabActivity.value = new Map()
})

const prompt: JsonlEntryData = { type: 'user', uuid: 'prompt', message: { role: 'user', content: 'work' } }
const says = (uuid: string, content: ContentBlock[], streaming?: boolean): JsonlEntryData => ({
  type: 'assistant', uuid, message: { role: 'assistant', content },
  ...(streaming === undefined ? {} : { __streaming: streaming, __streamingActiveBlock: content.length - 1 }),
})
const thinks = (thinking: string): ContentBlock => ({ type: 'thinking', thinking })
const text = (value: string): ContentBlock => ({ type: 'text', text: value })
const call = (id: string, name = 'Edit', input: unknown = { file_path: `${id}.ts` }): ContentBlock => ({ type: 'tool_use', id, name, input })
const result = (id: string): JsonlEntryData => ({ type: 'user', uuid: `${id}-result`,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })

function project(entries: JsonlEntryData[], thoughtsOpen?: boolean) {
  const toolResults = buildToolResultMap(entries)
  const view = displayRows({ visibleMerged: entries, merged: entries, ver: '', toolResults, systemLineCount: 0 },
    entries, undefined, false, true, { turnStartAt: () => undefined })
  return { live: liveTurn(view.rows, toolResults, thoughtsOpen), toolResults }
}
/** The feed as the viewer draws it: the rows, then the line. */
function draw(entries: JsonlEntryData[], compacting = false) {
  const { live, toolResults } = project(entries)
  act(() => render(<>
    <div>{live.rows.map(row => <JsonlEntry key={row.uuid} entry={row} toolResults={toolResults} />)}</div>
    <LiveTurnLine tabId="tab" live={live} compacting={compacting} toolResults={toolResults} />
  </>, root))
  return live
}
const spinners = () => root.querySelectorAll('.fa-spin').length
const label = () => root.querySelector('[data-live-turn] .turn-steps-current')?.textContent

describe.each(['claude', 'codex', 'antigravity'])('a running %s turn', (engine) => {
  const as = (...rows: JsonlEntryData[]) => [prompt, ...rows.map(row => ({ ...row, engine }) as JsonlEntryData)]

  it('has one activity line that keeps its element through every phase', () => {
    const thought = says('t1', [thinks('first')])
    const phases: Array<[string, JsonlEntryData[]]> = [
      ['Working', as()],
      ['Thinking', as(says('s1', [thinks('looking around')], true))],
      ['Thinking', as(thought)],
      ['Preparing Edit', as(thought, says('s2', [call('a')], true))],
      ['Edit a.ts', as(thought, says('a', [call('a')]))],
      ['Edit a.ts', as(thought, says('a', [call('a')]), result('a'))],
      ['Writing', as(thought, says('a', [call('a')]), result('a'), says('s3', [text('Half way')], true))],
      ['Edit b.ts', as(thought, says('a', [call('a')]), result('a'), says('p', [text('Half way')]), says('b', [call('b')]))],
    ]
    let line: Element | null = null
    let button: Element | null = null
    for (const [expected, entries] of phases) {
      draw(entries)
      expect(label()).toBe(expected)
      expect(spinners()).toBe(1)
      expect(root.querySelectorAll('[role="status"]')).toHaveLength(1)
      const now = root.querySelector('[data-live-turn]')
      expect(now).toBe(line ??= now)
      expect(root.querySelector('[data-live-turn] .turn-steps-summary')).toBe(button ??= root.querySelector('[data-live-turn] .turn-steps-summary'))
    }
  })

  it('leaves text for the reader in the feed, once, and only the work in the line', () => {
    const live = draw(as(says('s', [thinks('plan it'), text('Intermediate explanation'), call('a')], true)))
    expect(label()).toBe('Preparing Edit')
    expect(root.textContent!.split('Intermediate explanation')).toHaveLength(2)
    expect(live.rows.at(-1)!.message!.content).toEqual([text('Intermediate explanation')])
    expect(live.streaming).toHaveLength(1)
  })
})

it('finished steps before new text stay as a quiet row above it', () => {
  draw([prompt, says('a', [call('a')]), result('a'), says('s', [text('Now the answer')], true)])
  const rows = [...root.querySelectorAll('.turn-steps')]
  expect(rows).toHaveLength(2)
  expect(rows[0]!.classList.contains('turn-steps-running')).toBe(false)
  expect(rows[0]!.textContent).toContain('1 step')
  expect(rows[0]!.compareDocumentPosition(root.querySelector('.block-text')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('shows a retry and a compaction in the same line', () => {
  streamRetry.value = new Map([['tab', 'Rate limited: retrying in ~9s…']])
  draw([prompt, says('s', [thinks('x')], true)])
  expect(label()).toBe('Rate limited: retrying in ~9s…')
  draw([prompt], true)
  expect(label()).toBe('Compacting conversation…')
  expect(spinners()).toBe(1)
})

it('says that the turn waits for the person, without a spinner', () => {
  draw([prompt, says('q', [call('q', 'AskUserQuestion', { questions: [] })])])
  expect(label()).toBe('Waiting for your answer')
  expect(root.querySelector('[data-live-turn] .fa-spin')).toBeNull()
})

it('a queued message does not take the running turn over', () => {
  const queued: JsonlEntryData = { type: 'user', uuid: 'q1', submissionId: 'q1', message: { role: 'user', content: 'next' } }
  const { live } = project([prompt, says('s', [thinks('still at it')], true), queued])
  expect(live).toMatchObject({ key: 'live-prompt', label: 'Thinking', preview: 'still at it' })
  expect(live.rows.map(row => row.uuid)).toEqual(['prompt', 'q1'])
})

it('keeps thoughts in the feed for a reader who has them unfolded, and narrated ones always', () => {
  const streamed = says('s', [thinks('aloud')], true)
  expect(project([prompt, streamed], true).live.rows).toHaveLength(2)
  expect(project([prompt, streamed], false).live.rows).toHaveLength(1)
  expect(project([prompt, { ...streamed, thinkingDisplay: 'updates' }]).live.rows).toHaveLength(2)
})

it('steps opened during the turn stay open when they become history', () => {
  const button = () => root.querySelector<HTMLButtonElement>('[data-live-turn] button')!
  draw([prompt, says('s', [thinks('reasoning so far')], true)])
  act(() => button().click())
  expect(root.querySelector('[data-live-turn] .turn-steps-body')?.textContent).toContain('reasoning so far')
  draw([prompt, says('a', [call('a')])])
  expect(button().getAttribute('aria-expanded')).toBe('true')
  draw([prompt, says('a', [call('a')]), result('a'), says('s2', [text('Done')], true)])
  expect(root.querySelector('.turn-steps button')!.getAttribute('aria-expanded')).toBe('true')
  draw([prompt, says('b', [call('b')])])
  act(() => button().click())
  expect(button().getAttribute('aria-expanded')).toBe('false')
})

it("drops the glyph and the stale seconds of the CLI's status line", () => {
  expect(statusText('✳ Reading files… (12s · esc to interrupt)')).toBe('Reading files…')
  expect(statusText('·')).toBe('')
  expect(statusText(undefined)).toBe('')
})
