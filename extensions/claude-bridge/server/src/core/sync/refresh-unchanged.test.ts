import { expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ refresh: vi.fn((): boolean | void => undefined), sessions: [] as object[] }))
vi.mock('../pty/session-core', () => ({ getAllSessions: () => fixture.sessions }))
vi.mock('../pty/engine-drivers', () => ({ engineDriver: () => ({ userConfiguration: { refresh: fixture.refresh } }) }))
vi.mock('../pty/session-input-coordinator', () => ({ requestMaintenanceSubmission: vi.fn() }))
vi.mock('../pty/session-io', () => ({ sendToClient: vi.fn() }))

import { refreshUserConfigurations } from './refresh-configurations'

it('rewrites the configuration of an open chat only when its content changed', () => {
  fixture.sessions = [
    { bearerHash: 'me', cwd: '/a' },
    { bearerHash: 'other', cwd: '/a' },
  ]
  const upload = (revision: string | undefined) =>
    refreshUserConfigurations('me', undefined, undefined, { validation: () => 'accepted', revision: () => revision })
  upload('one')
  upload('one')
  expect(fixture.refresh).toHaveBeenCalledTimes(1)
  upload('two')
  expect(fixture.refresh).toHaveBeenCalledTimes(2)
  // A folder that was never published has no revision to compare.
  upload(undefined)
  expect(fixture.refresh).toHaveBeenCalledTimes(3)
  fixture.refresh.mockImplementationOnce(() => {
    throw new Error('disk')
  })
  upload('three')
  upload('three')
  expect(fixture.refresh).toHaveBeenCalledTimes(5)
})
