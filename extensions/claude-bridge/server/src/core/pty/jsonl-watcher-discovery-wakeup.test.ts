import { afterEach, expect, it, vi } from 'vitest'
import { JsonlWatcher } from './jsonl-watcher'

const activity = vi.hoisted(() => ({
  changed: () => {},
  reconcile: async () => {},
  clear: vi.fn(),
}))
vi.mock('../utils/file-activity', () => ({
  watchActivity: (_dir: string, changed: () => void, reconcile: () => Promise<void>) => {
    activity.changed = changed
    activity.reconcile = reconcile
    return { clear: activity.clear, close: activity.clear }
  },
}))

const watchers: JsonlWatcher[] = []
afterEach(() => {
  for (const watcher of watchers.splice(0)) watcher.stop()
  vi.restoreAllMocks()
})

it.each([false, true])('retains discovery events during an empty scan (fixed=%s)', async (fixed) => {
  const watcher = new JsonlWatcher(
    0,
    () => true,
    () => {},
  )
  watchers.push(watcher)
  const state = watcher as unknown as {
    scanForJsonl(): Promise<string | null>
    startTailing(): void
  }
  const pending = Promise.withResolvers<string | null>()
  const scan = vi.spyOn(state, 'scanForJsonl').mockReturnValueOnce(pending.promise).mockResolvedValue('chat.jsonl')
  const tail = vi.spyOn(state, 'startTailing').mockImplementation(() => {})
  watcher.start(fixed ? 'chat.jsonl' : undefined)
  await Promise.resolve()
  expect(scan).toHaveBeenCalledOnce()

  // The file appears after the first scan's snapshot. All notifications arrive
  // before that empty result: one further scan is owed, without any timer.
  for (let i = 0; i < 100; i++) activity.changed()
  const settled = activity.reconcile()
  pending.resolve(null)
  await settled

  expect(scan).toHaveBeenCalledTimes(2)
  expect(tail).toHaveBeenCalledOnce()
  expect(watcher.getFilePath()).toBe('chat.jsonl')
  activity.changed()
  await activity.reconcile()
  expect(scan).toHaveBeenCalledTimes(2)
})

it('does not discover or start tailing after stop during a scan', async () => {
  const watcher = new JsonlWatcher(
    0,
    () => true,
    () => {},
  )
  watchers.push(watcher)
  const state = watcher as unknown as {
    scanForJsonl(): Promise<string | null>
    startTailing(): void
  }
  const pending = Promise.withResolvers<string | null>()
  const scan = vi.spyOn(state, 'scanForJsonl').mockReturnValue(pending.promise)
  const tail = vi.spyOn(state, 'startTailing').mockImplementation(() => {})
  watcher.start('chat.jsonl')
  await Promise.resolve()
  activity.changed()
  const settled = activity.reconcile()
  watcher.stop()
  pending.resolve('chat.jsonl')
  await settled

  expect(scan).toHaveBeenCalledOnce()
  expect(tail).not.toHaveBeenCalled()
})
