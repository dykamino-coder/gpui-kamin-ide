// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({}) }))
vi.mock('./QueueWidget', () => ({ QueueWidget: () => null }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
import { WidgetsPanel } from './WidgetsPanel'
import { activeWidgets } from '../../signals/widgets'
import { activeTabId } from '../../signals/tabs'

afterEach(() => {
  render(null, document.body)
  activeWidgets.value = []
  activeTabId.value = null
})

it.each(['claude', 'codex', 'antigravity'])('%s shows cancelled questions and permissions without live controls', async (engine) => {
  activeTabId.value = engine
  activeWidgets.value = (['elicitation', 'permission'] as const).map((type, i) => ({
    requestId: String(i), type, resolved: true, closed: 'connection-lost',
    data: { tabId: engine, request: { requestId: String(i), toolName: 'Bash', message: 'Original question', input: {}, category: 'shell' } },
  }))
  await act(() => render(<WidgetsPanel />, document.body))
  expect(document.body.textContent?.match(/Cancelled: connection lost/g)).toHaveLength(2)
  expect(document.body.textContent).toContain('Original question')
  expect(document.body.textContent).toContain('Bash')
  expect(document.body.querySelectorAll('button, input, select, textarea')).toHaveLength(0)
})
