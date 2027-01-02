// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ submitText: vi.fn() }) }))

import { rememberCost } from '../../lib/recent-cost'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { UsageLimitsRow, ROW_HEIGHT } from './UsageLimitsRow'
import { activeTabId, tabs } from '../../signals/tabs'
import { setTabCost, setTabUsage, usageByTab } from '../../signals/session-usage'
import type { SessionUsage, TabInfo } from '@kamin/bridge-contracts/types'

const claudeUsage = (): SessionUsage => ({
  windows: [{ id: 'seven_day', label: 'Week (all)', percent: 34, resetsAt: new Date(Date.now() + 86_400_000).toISOString() }],
  contextPercent: 12,
  contextWindowSize: 1_000_000,
  autoCompactAt: 900_000,
  model: 'claude-opus-5-5',
  effort: null,
  observedAt: new Date().toISOString(),
})

let container: HTMLDivElement
const row = (): HTMLElement => container.querySelector('[data-testid="usage-limits-row"]') as HTMLElement

function show(engine: 'claude' | 'codex'): void {
  tabs.value = [{ id: 't1', engine, model: engine === 'codex' ? 'gpt-5.5' : 'claude-opus-5-5' } as unknown as TabInfo]
  activeTabId.value = 't1'
  act(() => { render(<UsageLimitsRow />, container) })
}

describe('status row under the chat input', () => {
  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    usageByTab.value = new Map()
  })
  afterEach(() => {
    act(() => { render(null, container) })
    container.remove()
  })

  it('reserves its height before any usage arrives, so late data cannot move the input', () => {
    expect(ROW_HEIGHT).toBe(27)
    show('claude')
    const before = row().getAttribute('style')!
    // The row is taller by the place of its button and gives the same back below: it takes ROW_HEIGHT.
    const [, tall, back] = before.replace(/\s+/g, '').match(/min-height:(\d+)px.*margin:0(?:px)?auto-(\d+)px/)!
    expect(Number(tall) - Number(back)).toBe(ROW_HEIGHT)
    expect(row().textContent).toBe('')
    expect(before).not.toContain('flex-wrap:wrap')
    act(() => { setTabUsage('t1', claudeUsage()) })
    expect(row().textContent).toContain('7d')
    expect(row().getAttribute('style')).toBe(before)
  })

  it('keeps the last whole-journal total across a new tab id until the server replaces it', () => {
    const chat = { id: 'old', account: 'a', conversationId: 'history', engine: 'claude' } as TabInfo
    rememberCost(chat, { cost: 3.33, engineCosts: [] })
    const reopen = (account: string) => {
      tabs.value = [{ ...chat, id: 'new', account, dormant: true }]
      activeTabId.value = 'new'
    }
    try {
      jsonlEntriesByTab.value = new Map([['new', [{ _pos: 7000, type: 'assistant',
        message: { role: 'assistant', model: 'claude-opus-4-6', usage: { input_tokens: 100000 } } } as never]]])
      reopen('a')
      act(() => { render(<UsageLimitsRow />, container) })
      expect(row().textContent).toContain('$3.33')
      act(() => { reopen('other') })
      expect(row().textContent).not.toContain('$')
      act(() => { reopen('a'); setTabCost('new', { cost: 3.63, engineCosts: [] }) })
      expect(row().textContent).toContain('$3.63')
    } finally {
      localStorage.removeItem('kbridge.costs.v1')
      jsonlEntriesByTab.value = new Map()
      setTabCost('new', null)
    }
  })

  it('keeps the plan slot empty until ChatGPT reports its own usage', () => {
    setTabUsage('t1', claudeUsage())
    show('codex')
    expect(row().textContent).not.toContain('7d')
    expect(row().textContent).not.toContain('34%')
    expect(row().textContent).toBe('')
    act(() => { setTabUsage('t1', { ...claudeUsage(), engine: 'codex', windows: [] }) })
    expect(container.querySelector('[data-testid="usage-plan-no-data"]')?.textContent).toBe('planno data')
  })

  it('shows the remaining percentage even when the account omits the reset time', () => {
    setTabUsage('t1', { ...claudeUsage(), engine: 'codex', windows: [{ id: 'seven_day', label: 'Weekly limit', percent: 17, resetsAt: null }] })
    show('codex')
    expect(row().textContent).toContain('17%')
    expect(row().querySelector('[title*="83% remaining"]')).not.toBeNull()
    expect(row().textContent).not.toContain('Invalid Date')
  })

  it('shows ChatGPT plan windows once the server reports them for the codex agent', () => {
    setTabUsage('t1', { ...claudeUsage(), engine: 'codex', windows: [{ id: 'primary', label: '5 hours', percent: 20, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }] })
    show('codex')
    expect(row().textContent).toContain('20%')
    expect(container.querySelector('[data-testid="usage-plan-no-data"]')).toBeNull()
  })

  it('leaves meter visibility to the container without measuring the page or hiding either value', () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390)
    try {
      setTabUsage('t1', { ...claudeUsage(), windows: [
        ...claudeUsage().windows,
        { id: 'five_hour', label: 'Five hours', percent: 20, resetsAt: null },
      ] })
      show('claude')
      expect(width).not.toHaveBeenCalled()
      expect(row().querySelectorAll('.usage-plan .usage-meter[aria-hidden="true"]')).toHaveLength(2)
      expect(row().textContent).toContain('34%')
      expect(row().textContent).toContain('20%')
    } finally {
      width.mockRestore()
    }
  })
})
