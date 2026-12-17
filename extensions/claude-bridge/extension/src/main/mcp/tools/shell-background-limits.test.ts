// Background shells are bounded: a start that produced no process is an error,
// not "started"; the number of running shells has a ceiling; a finished shell's
// output is kept for a while to be read, then released without waiting for the
// next start.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { BG_FINISHED_RETAIN_MS, MAX_BG_RUNNING, bashExecute, powerShellExecute, localBackgroundShellSnapshot, readBackgroundOutput } from './shell'

const mock = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mock.spawn }))
// These processes are synthetic: no shell opens a script. Script-file tests
// cover real creation/removal; this suite exercises the bounded maps/timers.
vi.mock('../../utils/script-file', () => ({
  scriptInvocation: (_kind: string, flags: string[], script: string) => ({
    args: [...flags, script], loader: script, file: { dispose: vi.fn() },
  }),
  assertCmdLineFits: vi.fn(),
}))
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
function finish(p: ReturnType<typeof proc>) {
  p.emit('exit', 0)
  p.emit('close', 0)
}
afterEach(() => {
  for (const p of started.splice(0)) finish(p)
  vi.useRealTimers()
})

it('bounds both retained shells and expiry timers even when starts outpace expiry', async () => {
  vi.useFakeTimers()
  const tab = 'burst'
  const first = await start(tab)
  const id = localBackgroundShellSnapshot(tab)[0]!.id.slice(6)
  finish(first.p)
  first.p.emit('exit', 9)
  expect(localBackgroundShellSnapshot(tab)[0]!.exitCode).toBe(0)
  for (let i = 1; i < 100; i++) finish((await start(tab)).p)
  const last = await start(tab)
  expect((await readBackgroundOutput({ bash_id: id }, { tabId: tab })).isError).toBe(true)
  expect(vi.getTimerCount()).toBe(99)
  finish(last.p)
  vi.advanceTimersByTime(BG_FINISHED_RETAIN_MS)
  expect(localBackgroundShellSnapshot(tab)).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it('a background command that produced no process is reported as not started', async () => {
  const { result } = await start('no-pid', false)
  expect((result as { isError?: boolean }).isError).toBe(true)
  expect(result.content[0]!.text).not.toMatch(/Background process started/)
  expect(result.content[0]!.text).toContain('Bash did not start')
  expect(localBackgroundShellSnapshot('no-pid')).toEqual([])
})

it('refuses a start past the running ceiling, and starts again once one ends', async () => {
  for (let i = 0; i < MAX_BG_RUNNING; i++) await start('busy')
  const { result } = await start('busy')
  expect((result as { isError?: boolean }).isError).toBe(true)
  expect(result.content[0]!.text).toContain(String(MAX_BG_RUNNING))
  expect(result.content[0]!.text).toMatch(/KillShell/)
  finish(started[0]!)
  const again = await start('busy')
  expect(again.result.content[0]!.text).toMatch(/Background process started/)
})

it('does not split an emoji at the preview boundary or consume either model cursor', async () => {
  const tabId = 'unicode-preview'
  const { p } = await start(tabId)
  const rest = 'x'.repeat(16383)
  p.stdout.write('older')
  p.stderr.write('\u{1f642}' + rest)
  await new Promise(resolve => setImmediate(resolve))
  const shell = localBackgroundShellSnapshot(tabId)[0]!
  expect(shell.output === rest).toBe(true)
  const read = () => readBackgroundOutput({ bash_id: shell.id.slice(6) }, { tabId })
  const output = (await read()).content[0]!.text
  expect(output).toContain('older')
  expect(output).toContain('\u{1f642}' + rest)
  expect((await read()).content[0]!.text).toContain('no new output')
})

it('a finished shell keeps its output for a while, then releases it', async () => {
  const { p } = await start('finished')
  const id = localBackgroundShellSnapshot('finished').at(-1)!.id.slice(6)
  vi.useFakeTimers()
  finish(p)
  expect((await readBackgroundOutput({ bash_id: id }, { tabId: 'finished' })).content[0]!.text).toMatch(/Status: (completed|exited|finished)/i)
  vi.advanceTimersByTime(BG_FINISHED_RETAIN_MS)
  expect((await readBackgroundOutput({ bash_id: id }, { tabId: 'finished' })).content[0]!.text).toMatch(/No background shell/)
})

it.each([bashExecute, powerShellExecute])('waits for both streams after exit before reporting completion (%#)', async execute => {
  const tabId = 'draining-' + pid
  const p = proc()
  started.push(p)
  mock.spawn.mockReturnValue(p)
  await execute({ command: 'synthetic', run_in_background: true }, { tabId })
  const bash_id = localBackgroundShellSnapshot(tabId)[0]!.id.slice(6)
  const read = async () => (await readBackgroundOutput({ bash_id }, { tabId })).content[0]!.text
  p.emit('exit', 0)
  expect(await read()).toContain('Status: running')
  p.stdout.end('last output')
  p.stderr.end('last error')
  await new Promise(resolve => setImmediate(resolve))
  p.emit('close', 0)
  const final = await read()
  expect(final).toContain('Status: exited')
  expect(final).toContain('last output')
  expect(final).toContain('last error')
  expect(await read()).toContain('no more output')
})

it('evicts by finish order even when a long job started first and timestamps tie', async () => {
  vi.useFakeTimers()
  const tab = 'finish-order'
  const long = await start(tab)
  const id = localBackgroundShellSnapshot(tab)[0]!.id.slice(6)
  for (let i = 1; i < 100; i++) finish((await start(tab)).p)
  long.p.stdout.write('fresh')
  finish(long.p)
  await start(tab)
  expect((await readBackgroundOutput({ bash_id: id }, { tabId: tab })).content[0]?.text).toContain('fresh')
  expect(localBackgroundShellSnapshot(tab)).toHaveLength(100)
  vi.advanceTimersByTime(BG_FINISHED_RETAIN_MS)
})

it('bounds the wait when a descendant inherits a pipe', async () => {
  vi.useFakeTimers()
  const tabId = 'inherited'
  const { p } = await start(tabId)
  p.emit('exit', 2)
  vi.advanceTimersByTime(501)
  const shell = localBackgroundShellSnapshot(tabId)[0]!
  expect(shell.running).toBe(false)
  expect(shell.exitCode).toBe(2)
  expect(shell.pipesOpen).toBe(true)
  const read = async () => (await readBackgroundOutput({ bash_id: shell.id.slice(6) }, { tabId })).content[0]!.text
  expect(await read()).toContain('descendant')
  p.emit('close', 2)
  expect(localBackgroundShellSnapshot(tabId)[0]?.pipesOpen).toBeUndefined()
  expect(await read()).toContain('no more output')
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(BG_FINISHED_RETAIN_MS)
})
