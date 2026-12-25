import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PumpTrigger } from './pump-trigger'
import { pendingWork } from './pump-listing'
import { fileActivityCounts } from '../utils/file-activity'

const SYNC = [
  'openSync',
  'readSync',
  'fstatSync',
  'statSync',
  'lstatSync',
  'readdirSync',
  'closeSync',
  'existsSync',
] as const

let root: string
const pumps: PumpTrigger[] = []
const createPump = (...args: ConstructorParameters<typeof PumpTrigger>) => {
  const pump = new PumpTrigger(...args)
  pumps.push(pump)
  return pump
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pump-trigger-'))
})
afterEach(() => {
  for (const pump of pumps.splice(0)) pump.stop()
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

const safetyMembers = () => fileActivityCounts().readers

describe('PumpTrigger', () => {
  it('copies on a write to the directory, without waiting for the safety check', async () => {
    let runs = 0
    const pump = createPump(
      root,
      () => void runs++,
      async () => false,
    )
    pump.start()
    expect(runs).toBe(1)
    await vi.waitFor(() => expect(fileActivityCounts().watchers).toBe(1))
    fs.writeFileSync(path.join(root, 'a.jsonl'), '{}\n')
    await vi.waitFor(() => expect(runs).toBeGreaterThan(1), { timeout: 5_000 })
    pump.stop()
  })

  it('watches the nearest ancestor until the directory appears, then copies', async () => {
    const dir = path.join(root, 'slug', 'conversation')
    let runs = 0
    const pump = createPump(
      dir,
      () => void runs++,
      async () => false,
    )
    pump.start()
    // An unrelated entry of the ancestor is not ours.
    fs.writeFileSync(path.join(root, 'other.txt'), 'x')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(runs).toBe(1)
    fs.mkdirSync(dir, { recursive: true })
    await vi.waitFor(() => expect(runs).toBeGreaterThan(1), { timeout: 5_000 })
    const seen = runs
    fs.writeFileSync(path.join(dir, 'a.jsonl'), '{}\n')
    await vi.waitFor(() => expect(runs).toBeGreaterThan(seen), { timeout: 5_000 })
    pump.stop()
  })

  it('an idle pump reads nothing synchronously, and stop clears its safety check', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    try {
      fs.writeFileSync(path.join(root, 'a.jsonl'), '{}\n')
      const stat = fs.statSync(path.join(root, 'a.jsonl'))
      const file = path.join(root, 'a.jsonl')
      const copied = { dir: root, since: stat.mtimeMs, file, size: stat.size, mtime: stat.mtimeMs, ctime: stat.ctimeMs }
      const before = safetyMembers()
      let runs = 0
      let checks = 0
      const probe = async () => {
        const found = await pendingWork(copied)
        checks++
        return found
      }
      const pump = createPump(root, () => void runs++, probe)
      pump.start()
      expect(safetyMembers()).toBe(before + 1)
      const spies = SYNC.map((name) => vi.spyOn(fs, name))
      for (let i = 0; i < 5; i++) {
        await vi.advanceTimersByTimeAsync(10_000)
        // Let the asynchronous probe settle on the real filesystem.
        await vi.waitFor(() => expect(checks).toBeGreaterThanOrEqual(i + 1))
        await new Promise((resolve) => setImmediate(resolve))
      }
      expect(spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(0)
      expect(runs).toBe(1)
      pump.stop()
      pump.stop()
      expect(safetyMembers()).toBe(before)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(checks).toBeGreaterThanOrEqual(5)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the safety check copies a change the watcher missed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    let work = false
    let runs = 0
    let checks = 0
    const pump = createPump(
      root,
      () => void runs++,
      async () => {
        checks++
        return work
      },
    )
    try {
      pump.start()
      await vi.waitFor(() => expect(checks).toBe(1))
      work = true
      await vi.advanceTimersByTimeAsync(10_000)
      await vi.waitFor(() => expect(runs).toBeGreaterThan(1))
      pump.stop()
    } finally {
      pump.stop()
      vi.useRealTimers()
    }
  })

  it('probes once after registration to cover a write during registration', async () => {
    let work = false
    let runs = 0
    const pump = createPump(
      root,
      () => {
        runs++
        work = false
      },
      async () => work,
    )
    pump.start()
    work = true
    await vi.waitFor(() => expect(runs).toBe(2))
  })
})
