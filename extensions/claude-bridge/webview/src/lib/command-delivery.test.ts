import { afterEach, expect, it, vi } from 'vitest'
import { activeTabId, tabs } from '../signals/tabs'
import { boundTabId } from '../signals/session-binding'
import { mcpLoading, tabPromptReady } from '../signals/connection'
import { submissions, type Submission } from '../signals/submissions'
import { localQueue } from '../signals/queue'
import { turnBusy } from './turn-busy'
import { snapshot } from './command-state'

vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))

afterEach(() => {
  submissions.value = new Map()
  localQueue.value = new Map()
  activeTabId.value = boundTabId.value = null
  tabPromptReady.value = new Map()
  tabs.value = []
})

it('blocks a missing transcript even if a previous prompt and binding remain cached', () => {
  activeTabId.value = boundTabId.value = 't'
  tabPromptReady.value = new Map([['t', true]])
  mcpLoading.value = false
  tabs.value = [{ id: 't', status: 'error', resumeNotFound: true }] as typeof tabs.value
  expect(snapshot()).toMatchObject({ resumeNotFound: true, busy: true, promptReady: false })
  tabs.value = [{ id: 't', status: 'connecting', resumeNotFound: true }] as typeof tabs.value
  expect(snapshot()).toMatchObject({ resumeNotFound: false, busy: true })
  tabs.value = [{ id: 't', status: 'connected' }] as typeof tabs.value
  expect(snapshot()).toMatchObject({ resumeNotFound: false, busy: false, promptReady: true })
})

it('ignores a cached ready prompt until the active tab reconnects', () => {
  activeTabId.value = boundTabId.value = 't'
  tabPromptReady.value = new Map([['t', true]])
  mcpLoading.value = false
  for (const status of ['disconnected', 'connecting', 'error'] as const) {
    tabs.value = [{ id: 'other', status: 'connected' }, { id: 't', status }] as typeof tabs.value
    expect(snapshot()).toMatchObject({ connectionStatus: status, promptReady: false, busy: true, working: false })
  }
  tabs.value = []
  expect(snapshot()).toMatchObject({ connectionStatus: null, promptReady: false, busy: true })
  tabs.value = [{ id: 't', status: 'connected' }] as typeof tabs.value
  expect(snapshot()).toMatchObject({ connectionStatus: 'connected', promptReady: true, busy: false })
})

it('reports a session refusal only for the active tab and clears it on recovery', () => {
  activeTabId.value = 't'
  tabs.value = [{ id: 'other', refusal: 'session-limit' }] as typeof tabs.value
  expect(snapshot().refusal).toBeUndefined()
  tabs.value = [{ id: 't', status: 'connecting', refusal: 'session-limit' }] as typeof tabs.value
  expect(snapshot().refusal).toBe('session-limit')
  tabs.value = [{ id: 't', status: 'connected' }] as typeof tabs.value
  expect(snapshot().refusal).toBeUndefined()
})

it('keeps commands busy while a queued message enters the terminal before the first working event', () => {
  activeTabId.value = boundTabId.value = 't'
  tabs.value = [{ id: 't', status: 'connected' }] as typeof tabs.value
  mcpLoading.value = false
  tabPromptReady.value = new Map([['t', true]])
  const check = (state: Submission['state'], queued: number, busy: boolean, committed = false) => {
    const row = { id: 's', text: 'hello', timestamp: '2026-12-14', state, committed }
    submissions.value = new Map([['t', [row]]])
    expect(turnBusy('t')).toBe(busy)
    expect(snapshot()).toMatchObject({ working: false, promptReady: true, busy, queued })
  }
  check('queued', 1, true)
  check('sending', 0, true)
  check('native', 1, true)
  check('native', 0, false, true)
  check('read', 0, false)
  localQueue.value = new Map([['t', [{ id: 'q', content: 'next', afterOrd: 2, enqueuedAt: 0 }]]])
  expect(snapshot()).toMatchObject({ queued: 1, busy: true })
})
