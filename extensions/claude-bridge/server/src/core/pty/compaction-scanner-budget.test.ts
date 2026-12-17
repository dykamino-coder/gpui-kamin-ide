import fsp from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'

const checks = vi.hoisted(() => [] as Array<() => Promise<void>>)
vi.mock('../utils/file-activity', () => ({
  watchActivity: (_dir: string, _changed: unknown, check: () => Promise<void>) => {
    checks.push(check)
    return { close() {} }
  },
}))
import { CompactionScanner } from './compaction-scanner'

afterEach(() => {
  checks.length = 0
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('reconciles only the selected directory when every other directory is overdue', async () => {
  vi.useFakeTimers()
  const read = vi.spyOn(fsp, 'readdir').mockResolvedValue([])
  vi.spyOn(fsp, 'stat').mockRejectedValue(new Error('missing'))
  const scanner = new CompactionScanner()
  const close = Array.from({ length: 20 }, (_, i) =>
    scanner.subscribe({
      dir: `dir-${i}`,
      currentFilePath: `dir-${i}/current.jsonl`,
      sessionCreatedAt: 0,
      onNewer() {},
    }),
  )
  try {
    await scanner.sweep()
    read.mockClear()
    vi.setSystemTime(Date.now() + 120_000)
    await checks[0]!()
    expect(read).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0]![0]).toBe('dir-0')
  } finally {
    close.forEach((fn) => fn())
  }
})
