// @vitest-environment jsdom
// Live 1.0.167 (F27): the Tools panel listed a failed Read as an ordinary call.
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

vi.mock('../../hooks/useBridge', () => ({
  useBridge: () => ({ onToolUsageOpen: () => () => {}, getToolUsageEntries: async () => [] }),
}))
vi.mock('../../signals/tabs', () => ({ activeTabId: { value: 't' }, tabs: { value: [] } }))
import { ToolsUsagePanel } from './ToolsUsagePanel'
import { activeTabId } from '../../signals/tabs'
import { initializing } from '../../signals/ui'
import { workspaceLink } from '../../signals/lost-link'
import { recordToolUsage, resetToolUsage } from '../../signals/tool-usage'

const root = document.createElement('div')
afterEach(() => { act(() => render(null, root)); resetToolUsage('t') })

it('marks the tool whose call failed and counts failures in the header', () => {
  recordToolUsage('t', [
    { type: 'assistant', uuid: 'a1', timestamp: '2026-12-09T10:00:00Z', message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read' }] } },
    { type: 'user', uuid: 'u1', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', is_error: true, content: 'Error' }] } },
    { type: 'assistant', uuid: 'a2', timestamp: '2026-12-09T10:00:01Z', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash' }] } },
  ])
  act(() => render(<ToolsUsagePanel />, root))
  const marks = [...root.querySelectorAll('.tool-usage-failed')].map(e => e.textContent?.trim())
  expect(marks).toEqual(['· 1 failed', '1'])
  const rows = [...root.querySelectorAll('button')].map(b => b.textContent)
  expect(rows.find(t => t?.includes('Read'))).toContain('1')
  expect(root.querySelectorAll('button .tool-usage-failed')).toHaveLength(1)
})

it('does not deny the open chat before the chats are known', () => {
  const chat = activeTabId.value
  try {
    activeTabId.value = null
    initializing.value = true
    act(() => render(<ToolsUsagePanel />, root))
    expect(root.textContent).toBe('Loading tool history…')
    expect(root.querySelector('[data-orb]'), 'the sign of a wait, not a line').not.toBeNull()
    act(() => { initializing.value = false })
    expect(root.textContent).toBe('No active session.')
  } finally {
    activeTabId.value = chat
  }
})

it('says why it waits without a connection, and nothing turns', () => {
  act(() => render(<ToolsUsagePanel />, root))
  expect(root.querySelector('[data-orb]')).not.toBeNull()
  act(() => workspaceLink('silent'))
  expect(root.textContent).toBe('No connection to the Bridge server.')
  expect(root.querySelector('[data-orb]')).toBeNull()
  act(() => workspaceLink('open'))
  expect(root.querySelector('[data-orb]')).not.toBeNull()
})
