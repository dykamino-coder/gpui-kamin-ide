// @vitest-environment jsdom
//! Служебная лента до и после раскрытия, включая догрузку истории.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it } from 'vitest'
import { foldTurnSteps, type ChatRow } from '@kamin/bridge-client/chat-view'
import { setTurnStepsMode } from '../../signals/turn-steps'
import { archiveEdge, ArchiveEdge, useArchiveRows } from './archive-rows'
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

it('joins loaded archive pages to the resident fold and keeps its key on eviction', () => {
  const live = foldTurnSteps([file('live.ts'), stop], { working: false }).rows[0]!
  const edge = archiveEdge()
  const older = [{ entries: [file('early.ts')] }, { entries: [file('next.ts')] }]
  function Pages({ loaded }: { loaded: boolean }) {
    const pages = useArchiveRows(loaded ? older : [{}], 'archive', undefined, undefined, live)
    return <>{pages.map(page => page?.rows.map(entry => <JsonlEntry entry={entry} />))}</>
  }
  function show(loaded: boolean) {
    act(() => render(<ArchiveEdge.Provider value={edge}>
      <Pages loaded={loaded} /><JsonlEntry entry={live} />
    </ArchiveEdge.Provider>, root))
  }
  show(false)
  const button = root.querySelector<HTMLButtonElement>('button.turn-steps-summary')!
  act(() => button.click())
  show(true)
  expect(root.querySelectorAll('.turn-steps-summary')).toHaveLength(1)
  expect(root.querySelector('button')).toBe(button)
  expect(root.querySelectorAll('.turn-steps-row')).toHaveLength(4)
  expect(root.textContent).toMatch(/early.ts.*next.ts.*live.ts.*Background tasks/)
  show(false)
  expect(root.querySelectorAll('.turn-steps-row')).toHaveLength(2)
})

it('offers the original restart notice directly without repeating the sentence', () => {
  draw([stop])
  expect(root.querySelector('.turn-steps-chevron')).toBeNull()
  expect(root.textContent).not.toContain('rebuild')
  act(() => root.querySelector<HTMLButtonElement>('.service-data-toggle')!.click())
  expect(root.textContent).toContain('rebuild')
})
