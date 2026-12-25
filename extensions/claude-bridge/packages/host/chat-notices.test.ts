import { beforeEach, expect, it, vi } from 'vitest'
const toasts = vi.hoisted(() => ({ spawnToast: vi.fn(), closeToastsMatching: vi.fn() }))
vi.mock('./main/notifications/toast-window', () => toasts)

import { chatNotices } from './chat-notices'
import { clearDisplayedTab, reportDisplayedTab } from './displayed-tab'
import type { TabManager } from './main/tab-manager'

type Notice = { kind: string; tabId: string; requestId?: string; title: string; message: string }
let shown: Notice[] = []

beforeEach(() => {
  clearDisplayedTab()
  shown = []
  toasts.spawnToast.mockImplementation((notice: Notice) => shown.push(notice))
  toasts.closeToastsMatching.mockImplementation((match: (notice: Notice) => boolean) => { shown = shown.filter(notice => !match(notice)) })
})

function chats() {
  const state = { active: 'open', visible: true }
  const tabs = { hooks: {} as TabManager['hooks'], getActiveTabId: () => state.active,
    getTab: (id: string) => ({ sessionTitle: `Chat ${id}`, label: id }) }
  const notices = chatNotices(tabs as never, () => state.visible)
  const plan = (tabId: string) => tabs.hooks.onElicitationRequest!(tabId, { requestId: `plan-${tabId}`, toolName: 'ExitPlanMode', message: '# Plan' } as never)
  return { state, notices, plan, hooks: tabs.hooks }
}

it('a chat on the screen gets no notice of its own question or of its end', () => {
  const { plan, hooks, notices } = chats()
  reportDisplayedTab('open')
  plan('open')
  hooks.onSessionIdle!('open', '')
  expect(shown).toEqual([])
  notices.dispose()
})

it('a chat the person does not see tells of its plan in words, without a tool name', () => {
  const { plan, state, notices } = chats()
  reportDisplayedTab('open')
  plan('other')
  expect(shown).toEqual([expect.objectContaining({ kind: 'question', tabId: 'other',
    title: 'A plan is waiting for your decision', message: 'Tab «Chat other»' })])
  // The same chat behind another panel is not seen either.
  state.visible = false
  plan('open')
  expect(shown.map(({ tabId }) => tabId)).toEqual(['other', 'open'])
  expect(JSON.stringify(shown.map(({ title, message }) => [title, message]))).not.toContain('ExitPlanMode')
  notices.dispose()
})

it('a notice goes once its chat is shown', () => {
  const { plan, state, notices } = chats()
  reportDisplayedTab('open')
  plan('other')
  state.active = 'other'
  expect(shown).toHaveLength(1)
  reportDisplayedTab('other')
  expect(shown).toEqual([])
  state.visible = false
  plan('other')
  state.visible = true
  notices.seen()
  expect(shown).toEqual([])
  notices.dispose()
})

it('a question that is no plan shows its own text', () => {
  const { hooks, notices } = chats()
  hooks.onElicitationRequest!('other', { requestId: 'q', toolName: 'Fixture', message: 'Which harbour?' } as never)
  expect(shown).toEqual([expect.objectContaining({ title: 'A chat is waiting for your answer', message: 'Which harbour?' })])
  hooks.onElicitationResolved!('other', 'q')
  expect(shown).toEqual([])
  notices.dispose()
})
