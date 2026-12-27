// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { TabActivity } from '../../../../packages/client/host/tab-activity'
import { tabs } from '../../signals/tabs'
import { notePendingPlugins } from '../../signals/ui'
import { PluginUpdateNotice } from './PluginUpdateNotice'

it('keeps a blocked plugin update across activity and clears it on rollback, sleep or replacement', () => {
  const activity = new TabActivity()
  const root = document.createElement('div')
  const receive = (frame: object, sessionId = 'one') => {
    const next = activity.read({ type: 'session:activity', sessionId, hookDriven: true, ...frame })
    act(() => notePendingPlugins('chat', next.pluginsPending))
    return next
  }
  tabs.value = [{ id: 'chat', status: 'connected' }] as typeof tabs.value
  act(() => render(<PluginUpdateNotice tabId="chat" />, root))
  try {
    receive({ isWorking: true })
    expect(receive({ pluginsPending: true }).isWorking).toBe(true)
    expect(receive({ isWorking: false }).pluginsPending).toBe(true)
    expect(root.textContent).toContain('Plugin changes will apply when this chat is idle.')
    receive({ pluginsPending: false })
    expect(root.textContent).toBe('')
    receive({ pluginsPending: true })
    receive({ hibernation: 'asleep' })
    expect(root.textContent).toBe('')
    receive({ pluginsPending: true })
    receive({}, 'two')
    expect(root.textContent).toBe('')
  } finally {
    act(() => render(null, root))
    tabs.value = []
  }
})
