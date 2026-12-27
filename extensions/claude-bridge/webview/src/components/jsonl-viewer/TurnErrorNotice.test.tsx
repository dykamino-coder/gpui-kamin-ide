// @vitest-environment jsdom
// A turn the engine ended on an error is one notice in the chat, the same for
// every engine: Claude writes it as an assistant API-error message, ChatGPT and
// Antigravity as an error-level system row; a spent quota reads "Usage limit".
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import type { JsonlEntryData } from '../../types/jsonl'
import { JsonlEntry } from './JsonlEntry'
import { modelMenuRequest, tabActivity } from '../../signals/ui'
import { activeTabId } from '../../signals/tabs'
import { clearStreamRetry, noteStreamRetry } from '../../signals/stream-retry'
import { ActivityStrip } from '../chat-header/ActivityStrip'

const root = document.createElement('div')
afterEach(() => act(() => render(null, root)))

const at = '2026-12-10T12:00:00.000Z'
const claude = (text: string, error: string): JsonlEntryData => ({
  type: 'assistant', uuid: 'c', timestamp: at, isApiErrorMessage: true, error,
  message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] },
})
const system = (engine: string, content: string, error?: string): JsonlEntryData =>
  ({ type: 'system', uuid: engine, timestamp: at, engine, level: 'error', content, ...(error ? { error } : {}) }) as JsonlEntryData

const QUOTA: Array<[string, JsonlEntryData, string]> = [
  ['claude', claude("You've hit your weekly limit · resets 7am (UTC)", 'rate_limit'), "You've hit your weekly limit · resets 7am (UTC)"],
  ['codex', system('codex', 'You have hit your usage limit.', 'rate_limit'), 'You have hit your usage limit.'],
  ['antigravity', system('antigravity', 'Model quota exhausted (RESOURCE_EXHAUSTED)', 'rate_limit'), 'Model quota exhausted (RESOURCE_EXHAUSTED)'],
]

function shown(entry: JsonlEntryData): HTMLElement {
  act(() => render(<JsonlEntry entry={entry} />, root))
  return root
}

describe('the notice of a turn that ended on an error', () => {
  it.each(QUOTA)('%s: a spent quota is one "Usage limit" notice with the engine text', (_engine, entry, text) => {
    const notice = shown(entry).querySelector<HTMLElement>('.turn-error')
    expect(notice).not.toBeNull()
    expect(notice!.dataset.errorKind).toBe('rate_limit')
    expect(notice!.querySelector('.turn-error-title')?.textContent).toBe('Usage limit')
    expect(notice!.querySelector('.turn-error-text')?.textContent).toBe(text)
    expect(root.querySelectorAll('.turn-error')).toHaveLength(1)
    // Nothing else repeats it: no role caption, no badge.
    expect(root.textContent).not.toMatch(/System|Provider usage limit/)
  })

  it.each(['claude', 'codex', 'antigravity'])('%s puts a nested network failure behind Details', engine => {
    const raw = 'unexpected status 502 Bad Gateway: connect EHOSTUNREACH [redacted]'
    const entry = engine === 'claude' ? claude(raw, 'server_error') : system(engine, raw, 'server_error')
    const notice = shown(entry).querySelector<HTMLElement>('.turn-error')!
    expect(notice.textContent).not.toMatch(/502|EHOSTUNREACH|redacted/)
    expect(notice.textContent).toMatch(/check.*proxy/i)
    expect(notice.dataset.action).toBe('retry')
    const details = notice.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    expect(details.textContent).toBe('Details')
    act(() => details.click())
    expect(notice.textContent).toContain(raw)
    act(() => details.click())
    expect(notice.textContent).not.toContain('redacted')
  })

  it('shows another error the same way, without a title it does not have', () => {
    for (const entry of [system('codex', 'stream disconnected', 'unknown'), system('antigravity', 'old row without kind'), claude('API Error: 500', 'server_error')]) {
      const notice = shown(entry).querySelector<HTMLElement>('.turn-error')
      expect(notice).not.toBeNull()
      expect(notice!.querySelector('.turn-error-title')).toBeNull()
    }
  })

  it.each([
    ['claude', claude("You've hit your weekly limit · resets 7am (UTC)", 'rate_limit'), 'Resets 7am (UTC)'],
    ['codex', system('codex', 'You’ve hit your usage limit. Try again at 3:04 PM.', 'rate_limit'), 'Resets 3:04 PM'],
    ['antigravity', system('antigravity', 'Quota exhausted. Your quota will reset after 4h12m.', 'rate_limit'), 'Resets 4h12m'],
  ] as const)('%s: a spent quota says when it resets and opens the model menu in one click', (_engine, entry, reset) => {
    modelMenuRequest.value = null
    const notice = shown(entry).querySelector<HTMLElement>('.turn-error')!
    expect(notice.querySelector('.turn-error-reset')?.textContent).toBe(reset)
    const button = notice.querySelector<HTMLButtonElement>('.turn-error-action')!
    expect(button.textContent).toBe('Switch model')
    act(() => button.click())
    expect(modelMenuRequest.value).not.toBeNull()
  })

  it('an expired sign-in offers to sign in; another error says how to retry', () => {
    expect(shown(system('codex', 'token expired', 'authentication_failed')).querySelector('.turn-error-action')?.textContent).toBe('Sign in')
    const other = shown(system('antigravity', 'stream disconnected', 'unknown'))
    expect(other.querySelector('.turn-error-action')).toBeNull()
    expect(other.querySelector('.turn-error-next')?.textContent).toBe('Send a message to try again.')
  })
})

const warning = {
  text: 'Bridge could not reach the model provider. Check the network and proxy settings on the Bridge server.',
  details: 'Falling back from WebSockets to HTTPS transport. unexpected status 502 Bad Gateway: connect EHOSTUNREACH',
}

it('shows a retry and its collapsible cause until progress, even through a long backoff', () => {
  vi.useFakeTimers()
  try {
    activeTabId.value = 'tab'
    tabActivity.value = new Map([['tab', { isWorking: true, rawTitle: '' }]])
    act(() => render(<ActivityStrip rows={[]} />, root))
    act(() => noteStreamRetry('tab', { reconnect: { warning } }))
    expect(root.textContent).toMatch(/check.*proxy/i)
    act(() => noteStreamRetry('tab', { reconnect: { attempt: 2, limit: 5, warning } }))
    act(() => { vi.advanceTimersByTime(30000) })
    expect(root.querySelector('[role=status]')?.textContent).toContain('Reconnecting… 2/5')
    expect(root.textContent).not.toMatch(/502|EHOSTUNREACH/)
    expect(root.querySelector('.turn-error')).toBeNull()
    const details = root.querySelector<HTMLButtonElement>('.turn-error-action')!
    act(() => details.click())
    expect(root.textContent).toContain(warning.details)
    act(() => noteStreamRetry('tab', { reconnect: null }))
    expect(root.textContent).toContain('Working')
    expect(root.textContent).not.toMatch(/Reconnecting|EHOSTUNREACH|Details|proxy/i)
  } finally {
    act(() => { clearStreamRetry('tab'); activeTabId.value = null; tabActivity.value = new Map() })
    vi.useRealTimers()
  }
})

it('does not replay a legacy transport warning beside the final card or a recovered answer', () => {
  const row = { ...system('codex', warning.details), uuid: 'notice:1:root', level: 'warning' } as JsonlEntryData
  expect(shown(row).textContent).toBe('')
  expect(shown({ ...row, content: 'Check your configuration' }).textContent).toContain('Check your configuration')
})
