// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'
import { activeTabId, tabs } from '../signals/tabs'
import { installInputDraftPort } from './input-draft-port'
import { settleShownChat, settlingSends } from './unanswered-sends'

const ask = vi.hoisted(() => vi.fn())
vi.mock('./bridge-transport', async original => ({ ...await original<object>(), inv: ask }))

it('reveals a lagging view with delivery before or after the tab list catches up', async () => {
  // Separate page modules, shared storage. The sender already has the new tab list.
  vi.resetModules()
  const sender = await import('../signals/tabs')
  const { rememberOriginal, sendMessageToTab } = await import('./send-message')
  const { receiveSubmission } = await import('../signals/submissions')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const edit = vi.fn()
  installInputDraftPort({ watch: () => () => {}, save() {}, ready: () => true, edit })
  const submitText = vi.fn()
  const bridge = { submitText } as unknown as KaminBridgeApi
  settleShownChat(bridge)
  try {
    for (const arrival of ['before', 'after']) {
      const tab = { id: arrival, chatKey: arrival, account: 'one', engine: 'claude', connectionAuthority: 'live' } as TabInfo
      hidden.mockReturnValue(true)
      tabs.value = [{ ...tab, connectionAuthority: 'previous' }]
      activeTabId.value = tab.id
      sender.tabs.value = [tab]
      rememberOriginal(tab.id, 'original', { text: 'original', attachments: [] })
      const id = sendMessageToTab(bridge, tab.id, 'original')
      const deliver = () => receiveSubmission(tab.id, { id, state: 'queued' })
      ask.mockClear().mockResolvedValue('pending')
      hidden.mockReturnValue(false)
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.waitFor(() => expect(settlingSends(tab.id)).toBe(false))
      expect(ask).toHaveBeenCalledWith('submission:draft', tab.id, id, 'native-admission', 'live', tab.id)
      expect(localStorage.getItem('kbridge.unanswered')).toContain(id)
      if (arrival === 'before') deliver()
      tabs.value = [tab]
      await vi.waitFor(() => expect(settlingSends(tab.id)).toBe(false))
      expect(edit).not.toHaveBeenCalled()
      if (arrival === 'after') deliver()
      expect(localStorage.getItem('kbridge.unanswered')).toBeNull()
      expect(submitText).toHaveBeenCalledOnce()
      submitText.mockClear()
    }
  } finally {
    hidden.mockRestore()
  }
})
