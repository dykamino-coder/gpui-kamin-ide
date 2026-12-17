import { expect, it, vi } from 'vitest'
import { planApprovalFor } from './ui-tools'

vi.mock('@kaminide/host-compat', () => ({ ipcMain: {} }))

it.each(['connection', 'session', 'chat', 'plan', 'closed', 'unchanged'])('binds an approval to its original plan (%s)', change => {
  let session = 'one', chat = 'first'
  let beforePlan = { workspace: 'readOnly' as const }
  const finishPlanMode = vi.fn()
  const connection = {
    getSessionId: () => session,
    getConversationId: () => chat,
    getPermissionSelection: () => ({ workspace: 'readOnly' as const, origin: 'manual' as const, beforePlan }),
    finishPlanMode,
  }
  let active: typeof connection | undefined = connection
  const approve = planApprovalFor(() => active)
  if (change === 'session') session = 'two'
  if (change === 'chat') chat = 'second'
  if (change === 'connection') active = { ...connection }
  if (change === 'plan') beforePlan = { ...beforePlan }
  if (change === 'closed') active = undefined
  expect(approve?.()).toBe(change === 'unchanged')
  expect(finishPlanMode).toHaveBeenCalledTimes(change === 'unchanged' ? 1 : 0)
})
