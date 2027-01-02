import { Button } from '../ui/Button'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { VNode } from 'preact'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { activeWidgets, showQuestion } from '../../signals/widgets'
import { LiveLoopWarning, LoopWarning } from './LoopWarning'
import { askCard } from '../../signals/question-cards.test-support'

const fixture = vi.hoisted(() => ({
  states: [] as unknown[],
  cursor: 0,
  observations: new Map<string, unknown>(),
  live: new Set<string>(),
  waiting: new Map<string, boolean>(),
  segments: new Map<string, string>(),
  archived: false,
  tabs: [] as Array<{ id: string; status: string }>,
  activity: new Map<string, { isWorking: boolean }>(),
}))
vi.mock('preact/hooks', () => ({
  useState: (initial: unknown) => {
    const index = fixture.cursor++
    if (index >= fixture.states.length) fixture.states[index] = typeof initial === 'function' ? initial() : initial
    return [
      fixture.states[index],
      (value: unknown) => {
        fixture.states[index] = typeof value === 'function' ? value(fixture.states[index]) : value
      },
    ]
  },
}))
vi.mock('../../signals/loop-observation', () => ({
  loopObservation: (tabId: string) => fixture.observations.get(tabId) ?? { current: null },
}))
vi.mock('../../signals/agents', () => ({
  tabJsonlLive: {
    get value() {
      return fixture.live
    },
  },
}))
vi.mock('../../signals/jsonl', () => ({ archivedViewTs: () => (fixture.archived ? '' : undefined) }))
vi.mock('../../signals/compact-segments', () => ({
  activeSegmentTsByTab: {
    get value() {
      return fixture.segments
    },
  },
}))
vi.mock('../../signals/unheard-stop', () => ({ stopAsked: vi.fn() }))
vi.mock('../../signals/ui', () => ({
  tabWaiting: {
    get value() {
      return fixture.waiting
    },
  },
  tabActivity: {
    get value() {
      return fixture.activity
    },
  },
}))
vi.mock('../../signals/tabs', () => ({
  tabs: {
    get value() {
      return fixture.tabs
    },
  },
}))
const interrupt = vi.fn()
const sendMessage = vi.fn()
const bridge = { interruptSession: interrupt, sendMessage } as unknown as KaminBridgeApi
const props = { bridge, tabId: 'tab', connected: true, working: true }
function render(overrides: Partial<typeof props> = {}) {
  fixture.cursor = 0
  return LoopWarning({ ...props, ...overrides })
}
function nodes(value: unknown): VNode<Record<string, any>>[] {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(nodes)
  const node = value as VNode<Record<string, any>>
  return [node, ...nodes(node.props?.children)]
}
function click(label: string) {
  const button = nodes(render()).find((n) => n.type === Button && n.props.children === label)
  expect(button).toBeDefined()
  button!.props.onClick()
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_700_000_100_000)
  interrupt.mockClear()
  sendMessage.mockClear()
  fixture.states = []
  fixture.cursor = 0
  fixture.live = new Set(['tab'])
  fixture.waiting = new Map()
  activeWidgets.value = []
  fixture.segments = new Map()
  fixture.archived = false
  fixture.tabs = [{ id: 'tab', status: 'connected' }]
  fixture.activity = new Map([['tab', { isWorking: true }]])
  fixture.observations = new Map([
    [
      'tab',
      {
        current: { key: 'turn', startedAt: 1_700_000_000_000, toolCalls: 4, repeatedCalls: 4, repeatedErrors: 0 },
        baseline: null,
      },
    ],
  ])
})
afterEach(() => {
  vi.useRealTimers()
})

it('connects the shipped chat notice to the selected tab state without subscribing the root', () => {
  const child = LiveLoopWarning({ bridge, tabId: 'tab' })
  expect(child.type).toBe(LoopWarning)
  expect(child.props).toMatchObject({ tabId: 'tab', connected: true, working: true })
  fixture.tabs[0].status = 'connecting'
  fixture.activity.clear()
  expect(LiveLoopWarning({ bridge, tabId: 'tab' }).props).toMatchObject({ connected: false, working: false })
})

it('stays quiet on a long turn with many different calls', () => {
  fixture.observations.set('tab', {
    current: { key: 'turn', startedAt: 1_700_000_000_000, toolCalls: 100, repeatedCalls: 1, repeatedErrors: 0 },
    baseline: { samples: 10, toolCalls: 2, durationMs: 1000 },
  })
  expect(render()).toBeNull()
  expect(interrupt).not.toHaveBeenCalled()
})

it('renders a polite inline notice without a timer, without sending input or interrupting', () => {
  const notice = render()
  expect(notice?.props.role).toBe('status')
  expect(notice?.props['aria-live']).toBe('polite')
  vi.advanceTimersByTime(60_000)
  expect(interrupt).not.toHaveBeenCalled()
  expect(sendMessage).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
it('interrupts exactly the selected tab only after a user clicks Interrupt', () => {
  render()
  expect(interrupt).not.toHaveBeenCalled()
  click('Interrupt')
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('tab')
  expect(sendMessage).not.toHaveBeenCalled()
  expect(render()).toBeNull()
})
it('dismisses for this turn without touching the agent and permits a later turn notice', () => {
  click('Dismiss')
  expect(render()).toBeNull()
  expect(interrupt).not.toHaveBeenCalled()
  const current = fixture.observations.get('tab') as { current: { key: string } }
  current.current.key = 'next-turn'
  expect(render()).not.toBeNull()
})
it.each(['replay', 'archived', 'segment', 'waiting', 'widget', 'disconnected', 'idle'])(
  'suppresses alerts during %s',
  (state) => {
    if (state === 'replay') fixture.live.clear()
    if (state === 'archived') fixture.archived = true
    if (state === 'segment') fixture.segments.set('tab', 'old')
    if (state === 'waiting') fixture.waiting.set('tab', true)
    if (state === 'widget') showQuestion('tab', 'askUser', 'choice', askCard('tab', 'choice'))
    expect(render({ connected: state !== 'disconnected', working: state !== 'idle' })).toBeNull()
    expect(interrupt).not.toHaveBeenCalled()
  },
)
it('keeps other tabs permission prompts from hiding the current tab signal', () => {
  showQuestion('other', 'askUser', 'choice', askCard('other', 'choice'))
  expect(render()).not.toBeNull()
})
