import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { SubagentJsonlWatcher } from './subagent-jsonl-watcher'

it('does not let a late registration reconciliation bypass backpressure', async () => {
  vi.useFakeTimers()
  const dir = mkdtempSync(join(tmpdir(), 'subagent-pressure-'))
  const file = join(dir, 'agent.jsonl')
  const line = JSON.stringify({ type: 'assistant', uuid: 'pending' }) + '\n'
  writeFileSync(file, line)
  let delivered!: () => void
  const delivery = new Promise<void>((resolve) => (delivered = resolve))
  const send = vi.fn(() => {
    if (send.mock.calls.length === 1) return false
    delivered()
    return true
  })
  const watcher = new SubagentJsonlWatcher('agent', file, send)
  const reader = watcher as unknown as { checkForNew(): Promise<void> }
  try {
    await reader.checkForNew()
    expect(send).toHaveBeenCalledTimes(1)
    expect(watcher.getLastOffset()).toBe(0)
    // watchActivity's registration probe can finish after the refused read.
    // Native changes and safety reconciliation share this same entry point.
    await reader.checkForNew()
    await reader.checkForNew()
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(399)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await delivery
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
    expect(watcher.getLastOffset()).toBe(Buffer.byteLength(line))
  } finally {
    watcher.stop()
    vi.useRealTimers()
    expect(resolve(dir).startsWith(resolve(tmpdir()) + sep)).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  }
})
