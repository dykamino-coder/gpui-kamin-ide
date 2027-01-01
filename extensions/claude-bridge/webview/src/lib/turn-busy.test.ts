import { afterEach, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { tabPromptReady } from '../signals/connection'
import { tabActivity } from '../signals/ui'
import { tabs } from '../signals/tabs'
import { submissions, type Submission } from '../signals/submissions'
import { turnBusy } from './turn-busy'

afterEach(() => {
  tabs.value = []
  tabPromptReady.value = new Map()
  tabActivity.value = new Map()
  submissions.value = new Map()
})

const sent = (state: Submission['state'], extra: Partial<Submission> = {}): Submission => ({
  id: 'm1',
  text: 'hi',
  timestamp: '2026-12-11T00:00:00.000Z',
  state,
  ...extra,
})

// Measured live: the composer shows Stop, the host relays the engine's idle
// snapshot (prompt ready, not working) while the message is still queued, and
// the CLI reports work ~120 ms later. Stop flipped to Send and back each turn.
it('keeps a turn busy while its message is on the way, though the engine still reports idle', () => {
  tabs.value = [{ id: 't', status: 'connected' }] as unknown as typeof tabs.value
  tabPromptReady.value = new Map([['t', true]])
  tabActivity.value = new Map([['t', { rawTitle: '', isWorking: false }]])
  expect(turnBusy('t')).toBe(false)
  for (const state of ['queued', 'sending', 'native'] as const) {
    submissions.value = new Map([['t', [sent(state)]]])
    expect(turnBusy('t')).toBe(true)
  }
  for (const done of [sent('read'), sent('fallback'), sent('uncertain'), sent('cancelled'), sent('queued', { committed: true }), sent('queued', { rejected: true })]) {
    submissions.value = new Map([['t', [done]]])
    expect(turnBusy('t')).toBe(false)
  }
  submissions.value = new Map([['other', [sent('queued')]]])
  expect(turnBusy('t')).toBe(false)
  tabs.value = [{ id: 't', status: 'disconnected' }] as unknown as typeof tabs.value
  submissions.value = new Map([['t', [sent('queued')]]])
  expect(turnBusy('t')).toBe(false)
})

it('keeps Stop while a side question is being answered, and not after it', () => {
  tabs.value = [{ id: 't', status: 'connected' }] as unknown as typeof tabs.value
  tabPromptReady.value = new Map([['t', true]])
  for (const [answer, busy] of [[sent('sending', { localResponse: '' }), true], [sent('sending', { localResponse: 'A te' }), true], [sent('read', { localResponse: 'A test' }), false]] as const) {
    submissions.value = new Map([['t', [answer]]])
    expect(turnBusy('t')).toBe(busy)
  }
})

it('offers no Stop while nothing gets through, though the chat still counts as connected', () => {
  const link = (more: object) => { tabs.value = [{ id: 't', status: 'connected', ...more }] as unknown as typeof tabs.value }
  tabActivity.value = new Map([['t', { rawTitle: '', isWorking: true }]])
  link({})
  expect(turnBusy('t')).toBe(true)
  link({ transportFailure: 'timeout' }) // the server does not answer
  expect(turnBusy('t')).toBe(false)
  link({})
  expect(turnBusy('t')).toBe(true)
})

// Every page frame is a full host window redraw; a background fade on each
// Send/Stop change drew ~56 extra frames per turn. Hover keeps its fade.
it('changes the send button between Send and Stop without a fade', () => {
  const css = readFileSync(new URL('../theme/components/widgets.css', import.meta.url), 'utf8')
  const base = css.match(/\n\.send-btn \{([^}]*)\}/)?.[1] ?? ''
  expect(base).toContain('background')
  expect(base).not.toMatch(/transition/)
  expect(css.match(/\n\.send-btn:hover \{([^}]*)\}/)?.[1] ?? '').toMatch(/transition: background/)
})
