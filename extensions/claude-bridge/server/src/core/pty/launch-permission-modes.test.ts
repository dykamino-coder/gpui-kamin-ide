import { beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { infoLog } from '../logging'
import { launchPermissionModes } from './launch-permission-modes'

vi.mock('../logging', () => ({ infoLog: vi.fn() }))
vi.mock('./permission-modes', () => ({
  engineModeChangeBlocker: () => undefined,
  selectedEngineMode: (session: PtySession) => session.launchConfig?.permissionMode,
  retainEngineMode: vi.fn(),
}))
vi.mock('./claude-permissions', () => ({ publishClaudePermissions: vi.fn() }))
vi.mock('./session-input-coordinator', () => ({ notifyAfterPreparation: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

it('records the launch-only mode restart reason before restarting the driver', async () => {
  const session = {
    id: 'launch-mode-session',
    permissionModes: ['default', 'plan'],
    launchConfig: { permissionMode: 'default' },
  } as unknown as PtySession
  const restart = vi.fn(async () => {
    expect(infoLog).toHaveBeenCalledExactlyOnceWith('Permission mode requires CLI restart', {
      session: session.id,
      target: 'plan',
      reason: 'mode is selected at launch',
    })
  })
  await expect(launchPermissionModes.change(session, 'plan', { isCurrent: () => true, restart })).resolves.toEqual({
    kind: 'applied',
  })
  expect(restart).toHaveBeenCalledOnce()
})

it('does not record a restart when the selected launch mode is unchanged', async () => {
  const session = {
    id: 'unchanged-mode-session',
    permissionModes: ['default', 'plan'],
    launchConfig: { permissionMode: 'plan' },
  } as unknown as PtySession
  const restart = vi.fn()
  await launchPermissionModes.change(session, 'plan', { isCurrent: () => true, restart })
  expect(restart).not.toHaveBeenCalled()
  expect(infoLog).not.toHaveBeenCalled()
})
