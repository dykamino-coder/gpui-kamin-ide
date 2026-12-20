import { afterEach, expect, it, vi } from 'vitest'
// Imported once at collection: a cold module graph under machine load must not
// spend the tests' own time budget.
import { runAntigravityCommand } from './antigravity-catalog'

type Done = (error: Error | null, stdout: string) => void
const runs = vi.hoisted(
  () =>
    [] as {
      args: string[]
      done: Done
      child: { exitCode: number | null; signalCode: string | null; kill: ReturnType<typeof vi.fn> }
    }[],
)
vi.mock('node:child_process', () => ({
  execFile: (_command: string, args: string[], _options: unknown, done: Done) => {
    const child = { exitCode: null, signalCode: null, kill: vi.fn(), once: vi.fn() }
    runs.push({ args, done, child })
    return child
  },
}))
vi.mock('./antigravity-home', () => ({
  prepareAntigravityHome: () => ({ home: '/home/agy', appDir: '/home/agy/app' }),
}))

afterEach(() => {
  runs.length = 0
  vi.useRealTimers()
})

it('runs one short agy command at a time', async () => {
  const first = runAntigravityCommand(['models'])
  const second = runAntigravityCommand(['--output-format', 'json', '-p', '/usage'])
  await vi.waitFor(() => expect(runs).toHaveLength(1))
  // Every pending continuation has run: the second command is still queued.
  await new Promise((resolve) => setImmediate(resolve))
  expect(runs).toHaveLength(1)
  runs[0]!.done(new Error('failed'), '')
  await expect(first).rejects.toThrow('failed')
  await vi.waitFor(() => expect(runs).toHaveLength(2))
  expect(runs[1]!.args).toEqual(['--output-format', 'json', '-p', '/usage'])
  runs[1]!.done(null, 'out')
  await expect(second).resolves.toBe('out')
})

it('kills an agy that outlives its limit and its polite signal', async () => {
  vi.useFakeTimers()
  void runAntigravityCommand(['models']).catch(() => {})
  await vi.waitFor(() => expect(runs).toHaveLength(1))
  const { child, done } = runs[0]!
  vi.advanceTimersByTime(30_000)
  expect(child.kill).not.toHaveBeenCalled()
  vi.advanceTimersByTime(3_000)
  expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  done(new Error('killed'), '')
})
