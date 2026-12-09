import { beforeEach, expect, it, vi } from 'vitest'

const mocked = vi.hoisted(() => ({ returnToDraft: vi.fn(), showToast: vi.fn() }))
vi.mock('../../lib/draft-owner', () => ({ returnToDraft: mocked.returnToDraft }))
vi.mock('../../signals/toasts', () => ({ showToast: mocked.showToast }))

const { putBack } = await import('./KeptRefusalNotice')
const { keptRefusals, noteKept } = await import('../../signals/kept-refusals')
const { receiveSubmission } = await import('../../signals/submissions')
const { MAX_DRAFT_BYTES } = await import('../../../shared/workspace-draft')

const item = { id: 'big', bytes: 4 * 1024 * 1024, warning: 'kept' }
const draft = { text: 'y'.repeat(item.bytes), attachments: [] }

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
  const bridge = { claimRefusalRestores: vi.fn(async () => [{ id: 'big', draft }]) }
  await putBack(bridge as never, 'tab', item, 'short typed text')
  expect(bridge.claimRefusalRestores).toHaveBeenCalledWith('tab', ['big'])
  expect(mocked.returnToDraft).toHaveBeenCalledWith('tab', 'submission:big:kept', draft)
  expect(keptRefusals.value.get('tab')).toBeUndefined()
})

it('keeps it while both together exceed the input, and says why', async () => {
  noteKept('tab', item)
  const bridge = { claimRefusalRestores: vi.fn(async () => [{ id: 'big', draft }]) }
  await putBack(bridge as never, 'tab', item, 'x'.repeat(MAX_DRAFT_BYTES - 1024))
  expect(bridge.claimRefusalRestores).not.toHaveBeenCalled()
  expect(mocked.showToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/Clear or shorten the input first/) }))
  expect(keptRefusals.value.get('tab')).toEqual([item])
})
