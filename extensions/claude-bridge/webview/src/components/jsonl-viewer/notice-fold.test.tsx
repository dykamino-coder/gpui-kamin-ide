// @vitest-environment jsdom
//! Служебная лента до и после раскрытия, включая догрузку истории.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it } from 'vitest'
import { foldTurnSteps, type ChatRow } from '@kamin/bridge-client/chat-view'
import { setTurnStepsMode } from '../../signals/turn-steps'
import { JsonlEntry } from './JsonlEntry'

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  setTurnStepsMode('folded')
})
const draw = (rows: ChatRow[], previous?: ReturnType<typeof foldTurnSteps>['folds']) => {
  const result = foldTurnSteps(rows, { working: false, known: () => false, previous })
  act(() => render(<>{result.rows.map(entry => <JsonlEntry key={entry.uuid} entry={entry} />)}</>, root))
  return result.folds
}
const file = (filename: string): ChatRow => ({ type: 'attachment', uuid: filename, attachment: { type: 'edited_text_file', filename } })
const stop: ChatRow = { type: 'user', uuid: 'stop', parentUuid: 'absent', isMeta: true,
  message: { content: '<agent-message from="system">[Notice] All your background tasks have been stopped due to server restart. Task: rebuild</agent-message>' } }

it('names the model once with its icon and no empty disclosure', () => {
  draw([{ type: 'system', uuid: 'switch', engine: 'antigravity', subtype: 'engine_switch', content: '→ Gemini 4 Neon' }])
  expect(root.textContent).toBe('Switched to Gemini 4 Neon')
  expect(root.querySelector('button')).toBeNull()
  expect(root.querySelector('[data-engine-icon]')).not.toBeNull()
})

it('keeps the open list after a prepend and names a failure on the closed list', () => {
  const first = draw([file('first.ts'), stop])
  expect(root.textContent).toBe('2 notices')
  const click = () => act(() => root.querySelector<HTMLButtonElement>('.turn-steps-summary')!.click())
  click()
  expect(root.textContent).toContain('Background tasks were stopped when the server restarted')
  expect(root.textContent).not.toMatch(/system|Notice|rebuild|agent-message/)
  act(() => root.querySelectorAll<HTMLButtonElement>('.service-data-toggle')[1]!.click())
  expect(root.textContent).toContain('rebuild')
  draw([{ type: 'system', uuid: 'err', subtype: 'api_error' }, file('first.ts'), stop], first)
  expect(root.querySelectorAll('.turn-steps-row')).toHaveLength(3)
  click()
  expect(root.textContent).toBe('3 notices · Request failed')
})

it('names the changed files on demand', () => {
  draw([file('one.ts'), file('two.ts')])
  expect(root.textContent).toBe('2 files changed outside the chat')
  act(() => root.querySelector<HTMLButtonElement>('.turn-steps-summary')!.click())
  expect(root.textContent).toContain('one.ts')
  expect(root.textContent).toContain('two.ts')
})
