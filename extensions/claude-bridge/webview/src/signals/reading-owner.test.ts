import { afterEach, expect, it, vi } from 'vitest'
import type { LayoutState } from '@kamin/bridge-contracts/types'
import { tabs, activeTabId } from './tabs'
import { bindPlaces, rememberScroll, restorePlaces, save, tabScrollMemory } from './scroll-memory'
import { watchReading } from './reading'
import { bindStepChoices, isTurnStepsOpen, rememberStepChoice, setTurnStepsMode, turnStepsOpen, turnStepsMode, stepChoiceKey } from './turn-steps'

vi.mock('../lib/webview-api', () => ({ vscodeApi: { getState: () => ({}), setState: vi.fn() } }))

const place = (scrollTop: number) => ({ atBottom: false, scrollTop, anchor: { key: 'same', offset: -8 } })
function open(conversationId?: string) {
  tabs.value = [{ id: 'T', conversationId }] as typeof tabs.value
  activeTabId.value = 'T'
}
afterEach(() => {
  save()
  bindPlaces()
  tabScrollMemory.clear()
  tabs.value = []
  activeTabId.value = null
})

it('flushes both owners when the tab branches before the write', () => {
  const sent: LayoutState[] = []
  bindPlaces(patch => sent.push(patch))
  open('A')
  const first = stepChoiceKey('same')
  rememberScroll('T', place(81))
  open('B')
  expect(stepChoiceKey('same')).not.toBe(first)
  expect(tabScrollMemory.get('T')).toBeUndefined()
  rememberScroll('T', place(212))
  save()
  expect(sent[0]?.reading?.places?.map(([id, p]) => [id, p.scrollTop])).toEqual([['chat:A', 81], ['chat:B', 212]])
})

it('compares dates within the same conversation even before tabs have loaded', () => {
  open('A')
  rememberScroll('T', place(81))
  restorePlaces([['T', { ...place(212), changedAt: 1 }]], [{ id: 'T', conversationId: 'B' }])
  open('B')
  expect(tabScrollMemory.get('T')?.scrollTop).toBe(212)
  open('A')
  expect(tabScrollMemory.get('T')?.scrollTop).toBe(81)
})

it('uses the owner at the click for both levels of step choices', () => {
  const patches: LayoutState[] = []
  bindStepChoices(change => patches.push(change))
  try {
    open()
    rememberStepChoice(stepChoiceKey('same'), true)
    rememberStepChoice(stepChoiceKey('same', 'thinking-0'), false)
    open('B')
    expect(patches.map(p => p.reading?.steps?.[0])).toEqual([
      [JSON.stringify(['tab:T', 'same', null]), true],
      [JSON.stringify(['tab:T', 'same', 'thinking-0']), false],
    ])
  } finally {
    bindStepChoices()
    turnStepsOpen.value = new Map()
  }
})

it('does not give a later occupant of T the reply for A', async () => {
  function request() {
    let resolve!: (reply: LayoutState) => void
    const promise = new Promise<LayoutState>(done => { resolve = done })
    return { promise, resolve }
  }
  const a = request()
  const b = request()
  const getLayout = vi.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
  const stop = watchReading({ getLayout }, [])
  turnStepsMode.value = 'folded'
  try {
    open('A')
    open('B')
    b.resolve({ reading: { places: [['T', place(212)]] } })
    await b.promise
    a.resolve({ reading: { places: [['T', place(81)]], steps: [[JSON.stringify(['T','same',null]), true]] } })
    await a.promise
    expect(tabScrollMemory.get('T')?.scrollTop).toBe(212)
    expect(isTurnStepsOpen('same')).toBe(false)
  } finally {
    stop()
    turnStepsOpen.value = new Map()
  }
})

it.each(['folded', 'expanded'] as const)('accepts choices made in another window after setting %s', async mode => {
  const row = JSON.stringify(['T', 'same', null])
  const part = JSON.stringify(['T', 'same', 'thinking-0'])
  let resolve!: (reply: LayoutState) => void
  const stale = new Promise<LayoutState>(done => { resolve = done })
  const later: LayoutState = { reading: { steps: [[row, true], [part, false]] } }
  const getLayout = vi.fn().mockReturnValueOnce(stale).mockResolvedValueOnce(later)
  const stop = watchReading({ getLayout }, [])
  try {
    open('A')
    setTurnStepsMode(mode)
    resolve({ reading: { steps: [[row, mode === 'folded']] } })
    await stale
    expect(turnStepsOpen.peek().size).toBe(0)

    // The host cleared the old choices. Another page then opened a turn in B
    // and closed its thinking block, before this page first opened B.
    open('B')
    await Promise.resolve()
    expect(isTurnStepsOpen('same')).toBe(true)
    expect(turnStepsOpen.peek().get(stepChoiceKey('same', 'thinking-0'))).toBe(false)
  } finally {
    stop()
    turnStepsOpen.value = new Map()
  }
})
