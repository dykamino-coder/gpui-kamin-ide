// @vitest-environment jsdom
// What a row or panel shows once: no caption repeating the row's own text or
// style, empty states as one status line, chat text in English.
import { afterEach, describe, expect, it } from 'vitest'
import { render, type ComponentChild } from 'preact'
import { act } from 'preact/test-utils'
import type { JsonlEntryData } from '../types/jsonl'
import { JsonlEntry } from './jsonl-viewer/JsonlEntry'
import { PlanList } from './right-panel/PlanList'
import { TodoList } from './right-panel/TodoList'

const root = document.createElement('div')
afterEach(() => act(() => render(null, root)))
const shown = (node: ComponentChild): HTMLElement => {
  act(() => render(node, root))
  return root
}
const at = '2026-12-10T12:00:00.000Z'

describe('no label repeats what the screen says', () => {
  it('draws a status line without a "System (subtype)" caption', () => {
    const row = { type: 'system', subtype: 'local_command', uuid: 's', timestamp: at, content: 'Model set to Opus' } as JsonlEntryData
    const text = shown(<JsonlEntry entry={row} />).textContent!
    expect(text).toContain('Model set to Opus')
    expect(text).not.toMatch(/System|local_command/)
  })

  it('draws an unknown command once, in its own words', () => {
    const row: JsonlEntryData = { type: 'user', uuid: 'u', timestamp: at, message: { role: 'user', content: 'Unknown command: /foo' } }
    expect(shown(<JsonlEntry entry={row} />).textContent!.match(/Unknown command/g)).toHaveLength(1)
  })

  it('captions a goal result once, in English', () => {
    const row: JsonlEntryData = {
      type: 'user', uuid: 'g', timestamp: at,
      message: { role: 'user', content: JSON.stringify({ ok: true, reason: 'All tests pass.\nDetails below.' }) },
    }
    const text = shown(<JsonlEntry entry={row} />).textContent!
    expect(text.match(/Goal/g)).toHaveLength(1)
    expect(text).toContain('Goal reached')
    // The row's timestamp follows the host locale; only the goal card promises
    // English captions. Keep the assertion independent of Windows date language.
    const goal = root.querySelector('.fa-circle-check')?.parentElement?.parentElement
    expect(goal).toBeTruthy()
    expect(goal!.textContent).not.toMatch(/[А-Яа-яЁё]/)
  })

  it.each([
    ['plan', <PlanList />, 'No active plan.'],
    ['todos', <TodoList />, 'No todos yet.'],
  ])('shows an empty %s list as one status line', (_name, node, line) => {
    const panel = shown(node)
    expect(panel.textContent).toBe(line)
    expect(panel.querySelector('i, code, br')).toBeNull()
  })
})
