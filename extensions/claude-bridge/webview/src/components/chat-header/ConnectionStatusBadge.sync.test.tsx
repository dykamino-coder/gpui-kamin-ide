// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it } from 'vitest'
import { ConnectionStatusBadge, SYNC_FAILED_LABEL } from './ConnectionStatusBadge'
import { applyConnectionEvent, resetConnectionReconciliation } from '../../signals/tab-connection-reconcile'
import type { ConnectionState, TabInfo } from '@kamin/bridge-contracts/types'

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  resetConnectionReconciliation()
})
const dot = () => root.querySelector('[role=img]') as HTMLElement

it('shows a failed workspace upload on the connected dot and clears it with the state', () => {
  act(() => render(<ConnectionStatusBadge status="connected" syncFailed />, root))
  expect(dot().getAttribute('aria-label')).toBe(`Connected. ${SYNC_FAILED_LABEL}`)
  expect(dot().dataset.tooltip).toBe(`Connected. ${SYNC_FAILED_LABEL}`)
  expect(dot().getAttribute('style')).toContain('var(--accent-yellow)')
  act(() => render(<ConnectionStatusBadge status="connected" />, root))
  expect(dot().getAttribute('aria-label')).toBe('Connected')
  expect(dot().getAttribute('style')).toContain('var(--accent-green)')
  // A lost connection says so first; the sync note belongs to a live chat.
  act(() => render(<ConnectionStatusBadge status="disconnected" syncFailed />, root))
  expect(dot().getAttribute('aria-label')).toBe('Disconnected')
})

it('says when new messages wait, including before a create', () => {
  for (const status of ['connecting', 'connected'] as const) {
    act(() => render(<ConnectionStatusBadge status={status} syncWait="Check file access. Retrying automatically." />, root))
    expect(dot().dataset.tooltip).toBe('Check file access. Retrying automatically. New messages wait for workspace hooks.')
    expect(dot().getAttribute('style')).toContain('var(--accent-yellow)')
  }
})

it('keeps the upload failure on the dot even during the reconnect countdown', () => {
  const message = 'Check file access. Retrying automatically.'
  act(() => render(<ConnectionStatusBadge status="connecting" nextRetryAt={Date.now() + 1000}
    error="Reconnecting..." syncFailed syncWait={message} />, root))
  expect(dot().dataset.tooltip).toBe(message + ' New messages wait for workspace hooks.')
  expect(dot().getAttribute('style')).toContain('var(--accent-yellow)')
})

it('carries the sync state from a connection event onto the tab and back', () => {
  const tab = { id: 't', status: 'connected', connectionAuthority: 'a', connectionAuthorityGeneration: 1,
    connectionAuthoritySequence: 1, connectionRevision: 1 } as TabInfo
  const state = (revision: number, workspaceSyncFailed?: boolean): ConnectionState => ({ status: 'connected',
    authority: 'a', authorityGeneration: 1, authoritySequence: 1, revision, ...(workspaceSyncFailed ? { workspaceSyncFailed } : {}) })
  const failed = applyConnectionEvent([tab], 't', state(2, true))
  expect(failed.tabs[0]!.workspaceSyncFailed).toBe(true)
  const cleared = applyConnectionEvent(failed.tabs, 't', state(3))
  expect(cleared.tabs[0]!.workspaceSyncFailed).toBeUndefined()
})
