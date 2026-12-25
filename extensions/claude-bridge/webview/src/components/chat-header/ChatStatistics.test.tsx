// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { setTabCost } from '../../signals/session-usage'
import { ChatStatistics } from './ChatStatistics'

it('reads only the selected chat’s published snapshot, updates in place and handles older hosts', () => {
  const root = document.createElement('div')
  const statistics = { userMessages: 3, assistantMessages: 5, tokens: null, toolCalls: 9,
    compactions: 2, engines: ['claude', 'codex'] }
  try {
    act(() => render(<ChatStatistics tabId="one" />, root))
    act(() => root.querySelector('button')!.click())
    expect(root.textContent).toContain('No statistics')
    act(() => setTabCost('two', { cost: 0, engineCosts: [], statistics }))
    expect(root.querySelector('dl')).toBeNull()
    act(() => setTabCost('one', { cost: 0, engineCosts: [], statistics }))
    const values = () => Array.from(root.querySelectorAll('dd'), el => el.textContent)
    expect(values().slice(0, 6)).toEqual(['8', '3', '5', '9', '2', 'Unavailable'])
    expect(values()).toHaveLength(7)
    expect(root.textContent).not.toContain('Agents')
    expect(values().at(-1)).toContain('Claude')
    act(() => setTabCost('one', { cost: 0, engineCosts: [], statistics: { ...statistics, tokens: 0 } }))
    expect(values()[5]).toBe('0')
  } finally {
    act(() => render(null, root))
    setTabCost('one', null)
    setTabCost('two', null)
  }
})
