// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { ActivityStrip } from '../chat-header/ActivityStrip'
import { buildToolResultMap, foldTurnSteps, isTurnSteps } from '@kamin/bridge-client/chat-view'
import { activeTabId, tabs } from '../../signals/tabs'
import { submissions } from '../../signals/submissions'
import { activeWidgets, showQuestion, markAnswered, reopenQuestion, settleQuestion } from '../../signals/widgets'
import { tabActivity } from '../../signals/ui'
import type { JsonlEntryData } from '../../types/jsonl'
import { turnStepsOpen } from '../../signals/turn-steps'
import { liveContent, currentActivity } from './live-turn'
import { askCard } from '../../signals/question-cards.test-support'

const box = document.createElement('div')
const prompt: JsonlEntryData = { type: 'user', uuid: 'prompt', message: { role: 'user', content: 'Inspect' } }
const note: JsonlEntryData = { type: 'assistant', uuid: 'note', __streaming: true, __streamingActiveBlock: 1,
  message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'Update' }] } }
const call: JsonlEntryData = { type: 'assistant', uuid: 'call',
  message: { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: 'file.ts' } }] } }
const result: JsonlEntryData = { type: 'user', uuid: 'result',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } }

afterEach(() => {
  act(() => render(null, box))
  tabActivity.value = new Map()
  activeWidgets.value = []
  activeTabId.value = null
  tabs.value = []
  submissions.value = new Map()
  turnStepsOpen.value = new Map()
})

it('keeps the same live region during preparation, execution, result, prose and a queued prompt', () => {
  activeTabId.value = 'tab'
  tabActivity.value = new Map([['tab', { isWorking: true, rawTitle: 'Thinking' }]])
  const draw = (...rows: JsonlEntryData[]) => {
    act(() => render(<ActivityStrip rows={rows} results={buildToolResultMap(rows)} />, box))
    return box.querySelector('[role=status]')
  }
  const status = draw(prompt)
  expect(status).not.toBeNull()
  expect(draw(prompt, { ...call, __streaming: true })).toBe(status)
  expect(status?.textContent).toContain('Preparing')
  expect(draw(prompt, call, { ...prompt, submissionId: 'later' })).toBe(status)
  expect(status?.textContent).toContain('Calling Read')
  expect(draw(prompt, call, result)).toBe(status)
  expect(status?.textContent).not.toContain('Calling')
  expect(draw(prompt, call, result, note)).toBe(status)
  expect(status?.textContent).toContain('Writing')
  expect(status?.textContent).not.toContain('hidden')
  expect(draw(call, prompt)?.textContent).not.toContain('Calling')
  act(() => { tabActivity.value = new Map() })
  expect(box.querySelector('[role=status]')).toBeNull()
})

it('keeps one status line from a side question to its answer, while the CLI calls itself idle, busy and idle', () => {
  activeTabId.value = 'tab'
  tabs.value = [{ id: 'tab', status: 'connected' } as never]
  const step = (state: string, isWorking: boolean, localResponse?: string) => {
    act(() => {
      tabActivity.value = new Map([['tab', { isWorking, rawTitle: '' }]])
      submissions.value = new Map([['tab', [{ id: 'q', text: '/btw what', timestamp: '', state, localResponse } as never]]])
      render(<ActivityStrip rows={[prompt]} />, box)
    })
    return box.querySelector('[role=status]')?.textContent
  }
  expect(step('sending', false)).toBe('Sending…')
  for (const working of [false, true, false]) expect(step('sending', working, '')).toBe('Working')
  expect(step('sending', false, 'A te')).toBe('Working')
  expect(step('read', false, 'A test')).toBeUndefined()
})

it('keeps prose and reindexes its cursor without mutating the streamed entry', () => {
  const shown = liveContent(note)!
  expect(shown.message?.content).toEqual([{ type: 'text', text: 'Update' }])
  expect(shown.__streamingActiveBlock).toBe(0)
  expect(note.message?.content).toHaveLength(2)
  expect(liveContent({ ...call, __streaming: true })).toBeNull()
  expect(liveContent(call)).toBe(call)
})

it('keeps images, questions, plans and widgets in the transcript', () => {
  const content = [{ type: 'image' }, ...['AskUserQuestion', 'ExitPlanMode', 'ShowWidget'].map(name =>
    ({ type: 'tool_use', name, input: {} }))]
  const row = { ...note, message: { role: 'assistant', content } } as JsonlEntryData
  expect(liveContent(row)).toBe(row)
})

it('only previews the live thought, never a previous block during a tool or the next prompt', () => {

  const content = [{ type: 'thinking', thinking: 'Review' }, { type: 'tool_use', name: 'Bash' }] as const
  const row: JsonlEntryData = { type: 'assistant', message: { role: 'assistant', content: [...content] }, __streaming: true }
  const preview = (entries: JsonlEntryData[]) => currentActivity(entries).preview
  expect(preview([{ ...row, __streamingActiveBlock: 0 }])).toBe('Review')
  expect(preview([{ ...row, __streamingActiveBlock: 1 }])).toBeUndefined()
  expect(preview([{ ...row, __streaming: false, __streamingActiveBlock: 0 }])).toBeUndefined()
  expect(preview([{ ...row, __streamingActiveBlock: 0 }, { type: 'user', message: { role: 'user', content: 'Next' } }])).toBeUndefined()
})

it('shows the send immediately without reviving the last tool, then hands off to engine activity', () => {
  activeTabId.value = 'tab'
  const pending = { id: 's', state: 'sending' as const, text: 'New', timestamp: '2026-12-11T00:00:00.000Z' }
  const state = (status: string) => { tabs.value = [{ id: 'tab', status }] as unknown as typeof tabs.value }
  state('connected')
  tabActivity.value = new Map([['tab', { isWorking: false, rawTitle: 'Old title' }]])
  act(() => render(<ActivityStrip rows={[call]} />, box))
  const status = () => box.querySelector('[role=status]')
  expect(status()).toBeNull()
  act(() => { submissions.value = new Map([['other', [pending]]]) })
  expect(status()).toBeNull()
  act(() => { submissions.value = new Map([['tab', [pending]]]) })
  expect(status()?.textContent).toContain('Sending')
  expect(status()?.textContent).not.toMatch(/Old title|Read/)
  act(() => state('disconnected'))
  expect(status()).toBeNull()
  act(() => state('connected'))
  const node = status()
  act(() => { tabActivity.value = new Map([['tab', { isWorking: true, rawTitle: '' }]]) })
  expect(status()).toBe(node)
  expect(status()?.textContent).toContain('Calling Read')
  act(() => {
    tabActivity.value = new Map()
    submissions.value = new Map([['tab', [{ ...pending, state: 'uncertain' }]]])
  })
  expect(status()).toBeNull()
})

it('keeps one expandable activity line through a queued follow-up and releases it on prose', () => {
  activeTabId.value = 'tab'
  tabActivity.value = new Map([['tab', { isWorking: true, rawTitle: 'Bash export SECRET=123' }]])
  const draw = (...rows: JsonlEntryData[]) => {
    const projection = foldTurnSteps(rows, { working: true })
    const fold = projection.rows.filter(isTurnSteps).find(item => item._turnSteps.running)
    act(() => render(<ActivityStrip rows={rows} results={buildToolResultMap(rows)} fold={fold} />, box))
    expect(box.querySelectorAll('[role=status]')).toHaveLength(1)
    expect(box.textContent).not.toContain('SECRET')
    return box.querySelector('[role=status]')
  }
  const status = draw(prompt)
  expect(draw(prompt, call)).toBe(status)
  const button = box.querySelector<HTMLButtonElement>('button.turn-steps-summary')!
  expect(button.textContent).toContain('Calling Read')
  expect(button.textContent).toContain('1 tool call')
  act(() => button.click())
  expect(draw(prompt, call, { ...prompt, uuid: 'later', submissionId: 'queued' })).toBe(status)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(box.querySelectorAll('.turn-steps-row')).toHaveLength(1)
  expect(draw(prompt, call, result)).toBe(status)
  expect(button.textContent).not.toContain('Calling')
  expect(button.textContent).toContain('last Read')
  expect(draw(prompt, call, result, note)).toBe(status)
  expect(box.querySelector('.turn-steps-body')).toBeNull()
  expect(button.textContent).toContain('Writing')
})

it('reports a pending card without a waiting hook, scoped to the chat and its receipt', () => {
  activeTabId.value = 'tab'
  tabActivity.value = new Map([['tab', { isWorking: true, rawTitle: '' }]])
  act(() => render(<ActivityStrip rows={[call]} />, box))
  const status = box.querySelector('[role=status]')!
  act(() => showQuestion('other', 'askUser', 'id', askCard('other', 'id')))
  expect(status.textContent).toContain('Calling Read')
  act(() => showQuestion('tab', 'askUser', 'id', askCard('tab', 'id')))
  expect(status.textContent).toContain('Waiting for your response')
  expect(status.querySelector('[aria-label="Waiting for you"]')).toBeTruthy()
  act(() => markAnswered('tab', 'askUser', 'id'))
  expect(status.textContent).toContain('Calling Read')
  act(() => { reopenQuestion('tab', 'askUser', 'id') })
  expect(status.textContent).toContain('Waiting for your response')
  act(() => settleQuestion('tab', 'id', 'askUser', { requestId: 'id', closed: 'connection-lost' }))
  expect(status.textContent).toContain('Calling Read')
  expect(box.querySelector('[role=status]')).toBe(status)
})

it('shows a question before work starts and hides elapsed work while a decision is pending', () => {
  activeTabId.value = 'tab'
  act(() => render(<ActivityStrip rows={[]} />, box))
  act(() => showQuestion('tab', 'askUser', 'q', askCard('tab', 'q')))
  expect(box.querySelector('[aria-label="Waiting for you"]')).not.toBeNull()
  const rows = [prompt, call]
  const fold = foldTurnSteps(rows, { working: true }).rows.filter(isTurnSteps).find(row => row._turnSteps.running)!
  fold._turnSteps.startMs = Date.now() - 21 * 60_000
  act(() => {
    tabActivity.value = new Map([['tab', { isWorking: true, rawTitle: '' }]])
    render(<ActivityStrip rows={rows} fold={fold} />, box)
  })
  expect(box.querySelector('.turn-steps-time')).toBeNull()
  expect(box.textContent).not.toContain('Working')
  act(() => markAnswered('tab', 'askUser', 'q'))
  expect(box.querySelector('.turn-steps-time')).not.toBeNull()
  expect(box.querySelector('[aria-label="Waiting for you"]')).toBeNull()
})

it('drops stale activity on disconnect, refusal and retry while retaining the last activity frame', () => {
  activeTabId.value = 'tab'
  const change = (status: string, fields = {}) => act(() => {
    tabs.value = [{ id: 'tab', status, ...fields }] as unknown as typeof tabs.value
  })
  change('connected')
  tabActivity.value = new Map([['tab', { isWorking: true, rawTitle: '' }]])
  act(() => render(<ActivityStrip rows={[]} />, box))
  expect(box.textContent).toContain('Working')
  change('disconnected', { manuallyDisconnected: true })
  expect(box.textContent).toBe('')
  change('connecting')
  expect(box.textContent).toBe('')
  change('error', { engineRefusal: 'sign-in' })
  expect(box.textContent).toBe('')
  change('connected')
  expect(box.textContent).toContain('Working')
})
