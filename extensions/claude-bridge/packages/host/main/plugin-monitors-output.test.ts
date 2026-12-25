import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import { PassThrough } from 'node:stream'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getMonitorLog, handleMonitorTriggerCommand, listMonitors, startMonitorsForTab, stopMonitorsForTab } from './plugin-monitors'
import { buildMonitorTriggerHooks } from './plugins/monitors/declarations'
import { setMonitorsWindow } from './plugins/monitors/page'

const stub = vi.hoisted(() => ({ spawn: vi.fn(), home: '', when: 'always' }))
vi.mock('child_process', async load => ({ ...await load<typeof import('child_process')>(), spawn: stub.spawn }))
vi.mock('os', async load => {
  const real = await load<typeof import('os')>()
  return { ...real, default: { ...real, homedir: () => stub.home } }
})
vi.mock('./plugins/enabled', () => ({
  listEnabledInstalledPlugins: async () => [{ key: 'sample@local', name: 'sample', installPath: stub.home }],
}))
vi.mock('./plugins/effective-manifest', () => ({
  readEffectivePluginManifest: async () => manifest(),
}))
function manifest() {
  return { monitors: [{ name: 'watch', command: 'watch', when: stub.when }] }
}

const id = 'tab/sample@local/watch'
afterEach(async () => {
  setMonitorsWindow(null)
  await stopMonitorsForTab('tab')
  if (stub.home) fs.rmSync(stub.home, { recursive: true, force: true })
  stub.spawn.mockReset()
})

async function start(when: string) {
  stub.home = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-output-'))
  stub.when = when
  const proc = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
  stub.spawn.mockReturnValue(proc)
  const notify = vi.fn()
  const send = vi.fn()
  setMonitorsWindow({ isDestroyed: () => false, webContents: { send } } as never)
  await startMonitorsForTab('tab', stub.home, notify)
  if (when !== 'always') {
    expect(stub.spawn).not.toHaveBeenCalled()
    const hooks = await buildMonitorTriggerHooks(stub.home, manifest(), 'sample@local')
    const command = (hooks.PreToolUse[0] as { hooks: { command: string }[] }).hooks[0].command
    await handleMonitorTriggerCommand('tab', command, { tool_input: { skill: 'sample:debug' } }, 'sample@local')
  }
  expect(stub.spawn).toHaveBeenCalledOnce()
  return { proc, notify, send }
}

for (const when of ['always', 'on-skill-invoke:debug']) {
  it(`drains pending ${when} output before publishing exit`, async () => {
    const { proc, notify, send } = await start(when)
    const bytes = Buffer.from('Я')
    proc.stdout.write(bytes.subarray(0, 1))
    proc.stderr.write('part')
    proc.emit('exit', 7, null)
    proc.stdout.end(bytes.subarray(1))
    proc.stderr.end('ial')
    proc.emit('close', 7, null)
    expect(getMonitorLog(id).slice(-3).map(row => row.text)).toEqual([
      'Я', 'partial', '[monitor] exited code=7 signal=none',
    ])
    expect(notify).toHaveBeenCalledExactlyOnceWith('sample@local', 'watch', 'Я')
    expect(send.mock.calls.at(-1)).toEqual(['monitor:status', { id, status: 'exited', exitCode: 7 }])
  })
}

it('keeps a failed spawn in error state after the pipes close', async () => {
  const { proc } = await start('always')
  proc.emit('error', new Error('failed spawn'))
  proc.emit('close', -2, null)
  expect(listMonitors()[0].status).toBe('error')
})

it('ignores stale pipe callbacks after a tab closes', async () => {
  const { proc, send } = await start('always')
  await stopMonitorsForTab('tab')
  send.mockClear()
  proc.stdout.end('late\n')
  proc.emit('close', 0, null)
  expect(send).not.toHaveBeenCalled()
})
