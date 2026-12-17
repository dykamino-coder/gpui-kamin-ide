import { expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { SubagentJsonlWatcher } from './subagent-jsonl-watcher'

it('coalesces changes received during a read and does not restart after stop', async () => {
  const empty = { size: 0, ino: 1, dev: 1, birthtimeMs: 1, mtimeMs: 1, ctimeMs: 1 } as Stats
  let release!: (value: Stats) => void
  const stat = vi.spyOn(fsp, 'stat').mockResolvedValue(empty)
  stat.mockImplementationOnce(() => new Promise<Stats>((resolve) => (release = resolve)))
  const watcher = new SubagentJsonlWatcher('agent', '/unused/transcript.jsonl', () => true)
  const reader = watcher as unknown as { checkForNew(): Promise<void> }
  try {
    const reading = reader.checkForNew()
    await reader.checkForNew()
    await reader.checkForNew()
    expect(stat).toHaveBeenCalledTimes(1)
    release(empty)
    await reading
    await Promise.resolve()
    expect(stat).toHaveBeenCalledTimes(2)
    watcher.stop()
    await reader.checkForNew()
    expect(stat).toHaveBeenCalledTimes(2)
  } finally {
    watcher.stop()
    stat.mockRestore()
  }
})
