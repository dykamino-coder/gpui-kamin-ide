// Background shells are bounded: a start that produced no process is an error,
// not "started"; the number of running shells has a ceiling; a finished shell's
// output is kept for a while to be read, then released without waiting for the
// next start.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { BG_FINISHED_RETAIN_MS, MAX_BG_RUNNING, bashExecute, localBackgroundShellSnapshot, readBackgroundOutput } from './shell'

const mock = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mock.spawn }))
vi.mock('./shell-foreground', () => ({ runForegroundCommand: vi.fn() }))
vi.mock('./shell-snapshot', () => ({
  getOrCreateSnapshot: async () => null,
  wrapCommandWithSnapshot: (s: string) => s,
  shouldUseLoginShell: () => false,
}))
vi.mock('../../plugin-helpers', () => ({ listEnabledPluginBinDirs: async () => [] }))
vi.mock('../../utils/command-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/command-runtime')>()),
  findBashExecutable: async () => 'bash',
  findPowerShellExecutable: async () => 'pwsh',
}))

let pid = 8_100_000
function proc(withPid = true) {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), unref: vi.fn(), kill: vi.fn(),
    pid: withPid ? pid++ : undefined,
  })
}
const started: ReturnType<typeof proc>[] = []
async function start(tabId: string, withPid = true) {
  const p = proc(withPid)
  started.push(p)
  mock.spawn.mockReturnValue(p)
  return { p, result: await bashExecute({ command: 'synthetic', run_in_background: true }, { tabId }) }
}
afterEach(() => {
  for (const p of started.splice(0)) p.emit('exit', 0)
  vi.useRealTimers()
})

it('a background command that produced no process is reported as not started', async () => {
  const { result } = await start('no-pid', false)
  expect((result as { isError?: boolean }).isError).toBe(true)
  expect(result.content[0]!.text).not.toMatch(/Background process started/)
  expect(result.content[0]!.text).toMatch(/did not start/)
  expect(localBackgroundShellSnapshot('no-pid')).toEqual([])
})

it('refuses a start past the running ceiling, and starts again once one ends', async () => {
  for (let i = 0; i < MAX_BG_RUNNING; i++) await start('busy')
  const { result } = await start('busy')
  expect((result as { isError?: boolean }).isError).toBe(true)
  expect(result.content[0]!.text).toMatch(/KillShell/)
  started[0]!.emit('exit', 0)
  const again = await start('busy')
  expect(again.result.content[0]!.text).toMatch(/Background process started/)
})

it('a finished shell keeps its output for a while, then releases it', async () => {
  const { p } = await start('finished')
  const id = localBackgroundShellSnapshot('finished').at(-1)!.id.slice(6)
  vi.useFakeTimers()
  p.emit('exit', 0)
  expect((await readBackgroundOutput({ bash_id: id })).content[0]!.text).toMatch(/Status: (completed|exited|finished)/i)
  vi.advanceTimersByTime(BG_FINISHED_RETAIN_MS)
  expect((await readBackgroundOutput({ bash_id: id })).content[0]!.text).toMatch(/No background shell/)
})
