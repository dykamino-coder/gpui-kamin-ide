// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import type { JsonlEntryData } from '../../types/jsonl'
import { resetTurnStepsState, revealEntry, setShownFolds, setTurnStepsMode } from '../../signals/turn-steps'
import { activeTabId } from '../../signals/tabs'
import { JsonlEntry } from './JsonlEntry'
import { foldHolding, foldTurnSteps, type TurnStepsEntry } from './turn-steps'

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  activeTabId.value = null
  resetTurnStepsState()
})

const at = (s: number): string => new Date(Date.UTC(2026, 11, 10, 12, 0, s)).toISOString()
const call = (id: string, s: number): JsonlEntryData => ({
  type: 'tool_group', uuid: `tool-group-${id}`, timestamp: at(s),
  _groupEntries: [{
    type: 'assistant', uuid: `${id}-call`, timestamp: at(s),
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${id}`, name: 'Read', input: { file_path: `${id}.ts` } }] },
  }],
})
const answer: JsonlEntryData = {
  type: 'assistant', uuid: 'ans', timestamp: at(72), message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
}
const turn = (working: boolean): TurnStepsEntry => {
  const rows: JsonlEntryData[] = [
    { type: 'user', uuid: 'p', timestamp: at(0), message: { role: 'user', content: 'go' } },
    call('a', 1), call('b', 2),
    ...(working ? [] : [answer]),
  ]
  const folded = foldTurnSteps(rows, { working })
  setShownFolds((uuid) => foldHolding(folded.folds, uuid))
  return folded.rows[1] as TurnStepsEntry
}

describe('TurnStepsEntry', () => {
  it('releases the unmounted viewer without removing its replacement', () => {
    const first = setShownFolds(uuid => 'old-' + uuid)
    const second = setShownFolds(uuid => 'new-' + uuid)
    first()
    expect(revealEntry('a')).toBe(true)
    second()
    expect(revealEntry('b')).toBe(false)
  })

  it('shows a finished turn folded as one row and unfolds the same rows on click', () => {
    act(() => render(<JsonlEntry entry={turn(false)} />, root))
    const button = root.querySelector<HTMLButtonElement>('.turn-steps-summary')!
    expect(button.textContent).toContain('2 steps')
    expect(button.textContent).toContain('worked 1 min 11 s')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(root.querySelector('.turn-steps-body')).toBeNull()
    act(() => button.click())
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(root.querySelectorAll('.turn-steps-row')).toHaveLength(2)
    expect(root.querySelectorAll('.tool-group-header')).toHaveLength(2)
  })

  it('collapses nested tools on the first click and restores that choice after a virtual remount', () => {
    setTurnStepsMode('folded')
    const show = () => act(() => render(<JsonlEntry entry={turn(false)} />, root))
    const groups = () => Array.from(root.querySelectorAll<HTMLButtonElement>('.tool-group-header'))
    const states = () => groups().map(button => button.getAttribute('aria-expanded'))
    show()
    act(() => root.querySelector<HTMLButtonElement>('.turn-steps-summary')!.click())
    expect(states()).toEqual(['true', 'true'])
    act(() => groups()[0]!.click())
    expect(states()).toEqual(['false', 'true'])
    act(() => render(null, root))
    show()
    expect(states()).toEqual(['false', 'true'])
    act(() => groups()[0]!.click())
    expect(states()).toEqual(['true', 'true'])
    act(() => setTurnStepsMode('expanded'))
    act(() => groups()[0]!.click())
    expect(states()).toEqual(['false', 'true'])
    act(() => setTurnStepsMode('expanded'))
    expect(states()).toEqual(['true', 'true'])
    act(() => setTurnStepsMode('folded'))
  })

  it('keeps identical row ids independent in different tabs', () => {
    const entry = turn(false)
    setTurnStepsMode('folded')
    const summary = () => root.querySelector<HTMLButtonElement>('.turn-steps-summary')!
    const group = () => root.querySelector<HTMLButtonElement>('.tool-group-header')!
    act(() => { activeTabId.value = 'first' })
    act(() => render(<JsonlEntry entry={entry} />, root))
    act(() => summary().click())
    act(() => group().click())
    act(() => { activeTabId.value = 'second' })
    expect(summary().getAttribute('aria-expanded')).toBe('false')
    act(() => summary().click())
    expect(group().getAttribute('aria-expanded')).toBe('true')
    act(() => { activeTabId.value = 'first' })
    expect(group().getAttribute('aria-expanded')).toBe('false')
  })

  it('names the running tool without putting its arguments into the summary', () => {
    act(() => render(<JsonlEntry entry={turn(true)} />, root))
    expect(root.querySelector('.turn-steps-current')?.textContent).toBe('Read')
    expect(root.querySelector('.turn-steps-time')).not.toBeNull()
  })

  it('opens every fold with expand all, and a jump to a hidden row opens its fold', () => {
    const entry = turn(false)
    act(() => render(<JsonlEntry entry={entry} />, root))
    act(() => setTurnStepsMode('expanded'))
    expect(root.querySelector('.turn-steps-body')).not.toBeNull()
    act(() => setTurnStepsMode('folded'))
    expect(root.querySelector('.turn-steps-body')).toBeNull()
    let opened = false
    act(() => { opened = revealEntry('b-call') })
    expect(opened).toBe(true)
    expect(root.querySelector('.turn-steps-body')).not.toBeNull()
  })
})
