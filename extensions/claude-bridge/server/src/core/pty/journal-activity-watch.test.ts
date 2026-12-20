import { expect, it, vi } from 'vitest'
import { JournalActivity } from './journal-activity'

const watch = vi.hoisted(() => ({
  changed: undefined as undefined | ((name?: string) => void),
  reconcile: undefined as undefined | (() => Promise<void>),
  clear: vi.fn(),
}))
vi.mock('../utils/file-activity', () => ({
  watchActivity: (_dir: string, changed: typeof watch.changed, reconcile: typeof watch.reconcile) => {
    watch.changed = changed
    watch.reconcile = reconcile
    return { clear: watch.clear }
  },
}))

it('keeps synchronous projections off asynchronous reconciliation and filters native events', async () => {
  const read = vi.fn(async () => undefined)
  const project = vi.fn()
  const activity = new JournalActivity(read)
  activity.watch('/journal/transcript.jsonl', project)
  await watch.reconcile!()
  expect(read).toHaveBeenCalledTimes(1)
  expect(project).not.toHaveBeenCalled()
  watch.changed!('unrelated.jsonl')
  expect(read).toHaveBeenCalledTimes(1)
  watch.changed!('transcript.jsonl')
  expect(project).toHaveBeenCalledTimes(1)
  await Promise.resolve()
  expect(read).toHaveBeenCalledTimes(2)
  activity.close()
  expect(watch.clear).toHaveBeenCalledOnce()
})
