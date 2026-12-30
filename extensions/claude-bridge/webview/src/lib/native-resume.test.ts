// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { installInputDraftPort } from './input-draft-port'
import { vscodeApi } from './webview-api'

it('recovers Enter from the replacement tab report without a reload or an explicit settle call', async () => {
  const sentences: unknown[][] = []
  const actions: string[] = []
  let checks = 0
  const post = vi.spyOn(vscodeApi, 'postMessage').mockImplementation(raw => {
    const frame = raw as { kind: string; channel: string; args: unknown[]; nativeAuthority?: string; generation: string; id: number }
    if (frame.kind === 'send') {
      actions.push(frame.channel)
      if (frame.channel === 'pty-submit-text') {
        sentences.push([frame.nativeAuthority, ...frame.args.slice(0, 3)])
      }
    } else if (frame.kind === 'invoke') {
      const result = frame.channel === 'submission:draft' ? (++checks === 1 ? {} : { admitted: false }) : 'test'
      if (frame.channel === 'submission:draft') actions.push('check')
      const data = { kind: 'invoke-reply', generation: frame.generation, id: frame.id, ok: true, result }
      queueMicrotask(() => window.dispatchEvent(new MessageEvent('message', { data })))
    }
  })
  const visible = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  try {
    await import('../bridge-shim')
    const { tabs, activeTabId } = await import('../signals/tabs')
    const { settleShownChat } = await import('./unanswered-sends')
    const { rememberOriginal, sendMessageToTab } = await import('./send-message')
    const tab = { id: 'tab', account: 'one', chatKey: 'session', createdAt: 'opening',
      engine: 'codex', connectionAuthority: 'old' } as TabInfo
    tabs.value = [tab]
    activeTabId.value = tab.id
    const bridge = window.kaminBridge
    let input = { text: 'newer', attachments: [] } as import('@kamin/bridge-contracts/workspace-draft').WorkspaceDraft
    installInputDraftPort({ watch: () => () => {}, save() {}, ready: () => true,
      async edit(_, change) {
        // The first editor was detached before its initial read finished.
        if (checks === 2) return
        input = change(input)
      } })
    settleShownChat(bridge)
    const text = '0123456789'.repeat(12) + 'done'
    rememberOriginal(tab.id, text, { text, attachments: [] })
    const id = sendMessageToTab(bridge, tab.id, text)
    window.dispatchEvent(new Event('kamin-host-replaced'))
    expect(sentences).toEqual([['old', tab.id, text, id]])
    const { submissions } = await import('../signals/submissions')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    tabs.value = [{ ...tab, connectionAuthority: 'new' }]
    await vi.advanceTimersByTimeAsync(0)
    expect(submissions.peek().get(tab.id)?.[0]?.warning).toContain('Delivery is unknown')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(input.text).toBe('newer')
    expect(localStorage.getItem('kbridge.unanswered')).toContain(id)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(localStorage.getItem('kbridge.unanswered')).toBeNull()
    expect(sentences).toEqual([['old', tab.id, text, id]])
    expect(input.text).toBe(text + '\nnewer')
    expect(actions).toEqual(['pty-submit-text', 'chat:resume', 'check', 'check', 'check', 'show-notification'])
  } finally {
    vi.useRealTimers()
    post.mockRestore()
    visible.mockRestore()
  }
})
