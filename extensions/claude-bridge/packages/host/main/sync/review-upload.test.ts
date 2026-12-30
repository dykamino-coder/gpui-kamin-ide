import { expect, it, vi } from 'vitest'
import { forceSync } from './force-sync'
import { reportProgramReviews, reviewUploaded, uploadReview } from './review-upload'

vi.mock('./force-sync', () => ({ forceSync: vi.fn() }))
vi.mock('./home-sync', () => ({ homeSyncSettings: () => ({ enabled: true, off: [] }) }))
vi.mock('./hook-approvals', () => ({ trackHookUpload: (job: unknown) => job, announceHookReview: vi.fn() }))

it('reports a late failure even after the page closed and a second answer uploaded', async () => {
  const report = vi.fn()
  const listener = reportProgramReviews(report)
  const ctx = { configStore: { get: () => ({ serverUrl: 'test', token: 'sample' }) } } as never
  let fail!: (reason: Error) => void
  vi.mocked(forceSync).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    .mockResolvedValueOnce({ ok: true } as never)
  uploadReview(ctx, 'sample', true)
  const first = reviewUploaded('sample')
  uploadReview(ctx, 'sample', true)
  await reviewUploaded('sample')
  fail(new Error('offline'))
  await first
  expect(report.mock.calls).toEqual([['sample', { ok: true, live: true }], ['sample', { ok: false, error: 'offline' }]])
  listener.dispose()
})
