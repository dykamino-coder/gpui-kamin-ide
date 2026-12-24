import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const probe = vi.hoisted(() => ({ works: false, started: 0 }))
vi.mock('child_process', () => ({
  spawn: (_file: string, args: string[]) => {
    probe.started++
    const out = new EventEmitter() as EventEmitter & { destroy(): void }
    out.destroy = () => {}
    const proc = Object.assign(new EventEmitter(), { stdout: out, kill: () => true, pid: undefined })
    const login = args.includes('-ilc')
    queueMicrotask(() => {
      if (probe.works) out.emit('data', Buffer.from(login ? '\u0001OCB-SNAPSHOT\u0001path\n/usr/bin\n' : '/usr/bin'))
      proc.emit('close', probe.works ? 0 : 1)
    })
    return proc
  },
}))
vi.mock('./windows-job-runner', () => ({ windowsJobRunner: () => undefined }))
vi.mock('../../../process-tree', () => ({ endProcessTree: async () => {} }))
vi.mock('../../utils/script-file', () => ({ writeShellSnapshot: () => ({ path: '/t/snapshot.sh', dispose: () => {} }) }))

import { disposeShellSnapshot, getOrCreateSnapshot } from './shell-snapshot'

beforeEach(() => { vi.useFakeTimers(); probe.works = false; probe.started = 0 })
afterEach(async () => { await disposeShellSnapshot(); vi.useRealTimers() })

it('takes the snapshot again some time after a failed one, without holding the command', async () => {
  expect(await getOrCreateSnapshot('bash')).toBeNull()
  probe.works = true
  expect(await getOrCreateSnapshot('bash')).toBeNull()
  expect(probe.started).toBe(2)
  vi.advanceTimersByTime(60_000)
  expect(await getOrCreateSnapshot('bash')).toBeNull()
  expect(await getOrCreateSnapshot('bash')).toBe('/t/snapshot.sh')
  expect(probe.started).toBe(4)
})

it('waits longer after each failure', async () => {
  await getOrCreateSnapshot('bash')
  vi.advanceTimersByTime(60_000)
  await getOrCreateSnapshot('bash')
  await getOrCreateSnapshot('bash')
  vi.advanceTimersByTime(60_000)
  await getOrCreateSnapshot('bash')
  expect(probe.started).toBe(4)
  vi.advanceTimersByTime(60_000)
  await getOrCreateSnapshot('bash')
  expect(probe.started).toBe(6)
})