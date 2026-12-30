import { expect, it, vi } from 'vitest'
const sessions = vi.hoisted(() => ({ all: [{ id: 'native' }], updateSession: vi.fn(async () => {}) }))
vi.mock('kaminide', () => ({ sessions }))

import { SessionIndicators } from './session-indicators'

it('a chat that waits unseen is marked in the strip once, and the mark goes with it', async () => {
  const indicators = new SessionIndicators(new Map([['tab', 'native']]))
  const patches = () => (sessions.updateSession.mock.calls as unknown as Array<[string, { metadata: object }]>).map(([, { metadata }]) => metadata)
  indicators.asking('tab', false)
  indicators.asking('tab', true)
  indicators.asking('tab', true)
  await Promise.resolve()
  expect(patches()).toEqual([{ bridgeAsks: true }])
  indicators.asking('tab', false)
  await Promise.resolve()
  expect(patches()).toEqual([{ bridgeAsks: true }, { bridgeAsks: false }])
  indicators.asking('tab', true)
  await Promise.resolve()
  indicators.forget('tab', true)
  expect(patches().at(-1)).toEqual({ bridgeStatus: 'disconnected', bridgeWorking: false, bridgeAsks: false })
})

it('a problem comes with its reason and leaves with it', async () => {
  sessions.updateSession.mockClear()
  const indicators = new SessionIndicators(new Map([['tab', 'native']]))
  const patches = () => (sessions.updateSession.mock.calls as unknown as Array<[string, { metadata: object }]>).map(([, { metadata }]) => metadata)
  indicators.status('tab', 'error', 'Antigravity is signed out')
  indicators.status('tab', 'error', 'Antigravity is signed out')
  await Promise.resolve()
  indicators.status('tab', 'connected', 'Antigravity is signed out')
  await Promise.resolve()
  indicators.status('tab', 'disconnected')
  await Promise.resolve()
  expect(patches()).toEqual([
    { bridgeStatus: 'error', bridgeProblem: 'Antigravity is signed out' },
    { bridgeStatus: 'connected', bridgeProblem: '' },
    { bridgeStatus: 'disconnected' },
  ])
})
