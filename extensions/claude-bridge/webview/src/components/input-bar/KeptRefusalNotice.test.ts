import { beforeEach, expect, it, vi } from 'vitest'

const mocked = vi.hoisted(() => ({ returnToDraft: vi.fn(), showToast: vi.fn() }))
vi.mock('../../lib/draft-owner', () => ({ returnToDraft: mocked.returnToDraft }))
vi.mock('../../signals/toasts', () => ({ showToast: mocked.showToast }))

const { putBack, resolveKept } = await import('./KeptRefusalNotice')
const { keptRefusals, noteKept } = await import('../../signals/kept-refusals')
const { receiveSubmission } = await import('../../signals/submissions')
const { MAX_DRAFT_BYTES } = await import('@kamin/bridge-contracts/workspace-draft')

const item = { id: 'big', bytes: 4 * 1024 * 1024, warning: 'kept' }

beforeEach(() => {
  keptRefusals.value = new Map()
  mocked.returnToDraft.mockReset()
  mocked.showToast.mockReset()
})

it('a kept-refusal receipt shows a notice instead of touching the input', () => {
  receiveSubmission('tab', { id: 'big', state: 'cancelled', rejected: true, kept: { bytes: item.bytes }, warning: 'kept' })
  expect(keptRefusals.value.get('tab')).toEqual([item])
  expect(mocked.returnToDraft).not.toHaveBeenCalled()
})

it('puts a kept refusal back once the input has room, taking it from the host', async () => {
  noteKept('tab', item)
  const bridge = { resolveKeptRefusal: vi.fn(async () => 'done') }
  await putBack(bridge as never, 'tab', item, 'short typed text')
  expect(bridge.resolveKeptRefusal).toHaveBeenCalledWith('tab', 'big', 'restore')
  expect(mocked.returnToDraft).not.toHaveBeenCalled()
  expect(keptRefusals.value.get('tab')).toBeUndefined()
})

it('keeps it while both together exceed the input, and says why', async () => {
  noteKept('tab', item)
  const bridge = { resolveKeptRefusal: vi.fn(async () => 'done') }
  await putBack(bridge as never, 'tab', item, 'x'.repeat(MAX_DRAFT_BYTES - 1024))
  expect(bridge.resolveKeptRefusal).not.toHaveBeenCalled()
  expect(mocked.showToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/Clear or shorten the input first/) }))
  expect(keptRefusals.value.get('tab')).toEqual([item])
})

it.each(['restore', 'discard'] as const)('keeps the card after a failed %s until another view confirms', async action => {
  noteKept('tab', item)
  const bridge = { resolveKeptRefusal: vi.fn().mockRejectedValue(new Error('offline')) }
  await resolveKept(bridge as never, 'tab', item.id, action)
  expect(keptRefusals.value.get('tab')).toEqual([item])
  expect(mocked.showToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }))
  receiveSubmission('tab', { id: item.id, state: 'cancelled', rejected: true, kept: null })
  expect(keptRefusals.value.get('tab')).toBeUndefined()
})
