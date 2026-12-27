import { expect, it, vi } from 'vitest'
import { warnLog } from '../logging'
import { rollbackRestart } from './restart-rollback'

vi.mock('../logging', () => ({ warnLog: vi.fn() }))

it('restores later settings even after two failing undo steps and reports both failures', () => {
  const restore = vi.fn()
  const fail = () => {
    throw new Error('EIO')
  }
  rollbackRestart({ marker: fail, segment: fail, effort: restore, model: restore })
  expect(restore).toHaveBeenCalledTimes(2)
  expect(warnLog).toHaveBeenCalledTimes(2)
})
