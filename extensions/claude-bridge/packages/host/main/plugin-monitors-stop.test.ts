import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'

// Stopping a monitor reports "stopped" only after its process really ended.

const fixture = vi.hoisted(() => ({ root: '', programPid: 0, shellPid: 0, treeKill: 'works' as 'works' | 'fails' }))
vi.mock('./plugins/enabled', () => ({
  listEnabledInstalledPlugins: async () => [{ key: 'watch@local', name: 'watch', marketplace: 'local', installPath: fixture.root }],
}))
vi.mock('./plugins/effective-manifest', () => ({
  readEffectivePluginManifest: async () => ({}),
}))
// The Windows tree killer is a system tool whose speed depends on the host
// (it waits on WMI). Stand in for it with the same contract: it ends the shell
// and the program it started and exits 0, or ends nothing and exits 1.
vi.mock('child_process', async load => {
  const real = await load<typeof import('child_process')>()
  const spawn = ((command: string, args: readonly string[], options: object) => {
    if (command !== 'taskkill') return real.spawn(command, args as string[], options)
    const killer = Object.assign(new EventEmitter(), { kill: () => true })
    fixture.shellPid = Number(args[args.indexOf('/pid') + 1])
    setTimeout(() => {
      if (fixture.treeKill === 'fails') return killer.emit('close', 1, null)
      for (const pid of [fixture.programPid, Number(args[args.indexOf('/pid') + 1])]) {
        try { process.kill(pid) } catch { /* already gone */ }
      }
      killer.emit('close', 0, null)
    }, 50)
    return killer
  }) as typeof real.spawn
  return { ...real, default: { ...real, spawn }, spawn }
})

import { listMonitors, startMonitorsForTab, stopMonitorsForTab } from './plugin-monitors'
import { setMonitorsWindow } from './plugins/monitors/page'

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

afterEach(async () => {
  setMonitorsWindow(null)
  for (const pid of [fixture.programPid, fixture.shellPid]) if (pid && alive(pid)) process.kill(pid)
  await vi.waitFor(() => expect([fixture.programPid, fixture.shellPid].some(pid => pid && alive(pid))).toBe(false), { timeout: 5_000 })
  // Windows releases an ended process's working directory a moment later.
  if (fixture.root) await vi.waitFor(() => fs.rmSync(fixture.root, { recursive: true, force: true }), { timeout: 10_000, interval: 100 })
  fixture.treeKill = 'works'
})

async function start(tab: string) {
  fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-stop-'))
  const script = path.join(fixture.root, 'watch.js')
  const pidFile = path.join(fixture.root, 'pid')
  fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => console.log('tick'), 1000)\n`)
  fs.mkdirSync(path.join(fixture.root, 'monitors'))
  fs.writeFileSync(path.join(fixture.root, 'monitors', 'monitors.json'), JSON.stringify([
    { name: 'watch', command: `"${process.execPath}" "${script}"`, when: 'always' },
  ]))
  const events: Array<[string, any]> = []
  setMonitorsWindow({ isDestroyed: () => false, webContents: { send: (channel: string, payload: unknown) => events.push([channel, payload]) } } as never)
  const [id] = await startMonitorsForTab(tab, fixture.root)
  // The monitor command runs under a shell; the pid is the program's own.
  await vi.waitFor(() => expect(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8')).toBeTruthy(), { timeout: 10_000 })
  fixture.programPid = Number(fs.readFileSync(pidFile, 'utf8'))
  return { id, events }
}

it('a stopped monitor is reported stopped only once its process tree has exited', async () => {
  const { id, events } = await start('tab')
  // A failure says what had happened by then: the events, the processes, the time.
  const began = Date.now()
  const state = () => JSON.stringify({
    ms: Date.now() - began,
    events: events.map(([channel, payload]) => [channel, payload?.status ?? payload?.error ?? null]),
    program: [fixture.programPid, alive(fixture.programPid)],
    shell: [fixture.shellPid, fixture.shellPid ? alive(fixture.shellPid) : null],
    monitors: listMonitors().map(monitor => [monitor.id === id, monitor.status]),
  })
  expect(alive(fixture.programPid), state()).toBe(true)
  const stopping = stopMonitorsForTab('tab')
  expect(stopping).toBeInstanceOf(Promise)
  expect(events.some(([channel]) => channel === 'monitor:stopped'), state()).toBe(false)
  await stopping
  expect(events.some(([channel, payload]) => channel === 'monitor:stopped' && payload.id === id), state()).toBe(true)
  expect(alive(fixture.programPid), state()).toBe(false)
  expect(listMonitors().some(monitor => monitor.id === id), state()).toBe(false)
}, 30_000)

it('a chat that signs in again gets its monitors back', async () => {
  const { id } = await start('again')
  const before = fixture.programPid
  // A reconnect stops the chat's monitors and starts them without waiting.
  const stopping = stopMonitorsForTab('again')
  expect(await startMonitorsForTab('again', fixture.root)).toEqual([id])
  await stopping
  expect(alive(before)).toBe(false)
  expect(listMonitors().map(({ id, status }) => ({ id, status }))).toEqual([{ id, status: 'running' }])
  const pidFile = path.join(fixture.root, 'pid')
  await vi.waitFor(() => expect(Number(fs.readFileSync(pidFile, 'utf8')) || before).not.toBe(before), { timeout: 10_000 })
  fixture.programPid = Number(fs.readFileSync(pidFile, 'utf8'))
  await stopMonitorsForTab('again')
  expect(listMonitors()).toEqual([])
}, 30_000)

it('a monitor does not run in another folder while that of its chat is not there', async () => {
  const { events } = await start('kept')
  await stopMonitorsForTab('kept')
  const shop = path.join(fixture.root, 'shop')
  expect(await startMonitorsForTab('kept', shop)).toEqual([])
  expect(events.at(-1)).toEqual(['monitor:error', expect.objectContaining({ error: expect.stringContaining(`The folder ${shop} is not there`) })])
  expect(listMonitors()).toEqual([])
  await stopMonitorsForTab('kept')
}, 30_000)

it.runIf(process.platform === 'win32')('a monitor whose tree could not be ended is reported as an error, not as stopped', async () => {
  const { id, events } = await start('stuck')
  fixture.treeKill = 'fails'
  await stopMonitorsForTab('stuck')
  expect(events.some(([channel]) => channel === 'monitor:stopped')).toBe(false)
  expect(events.some(([channel, payload]) => channel === 'monitor:error' && /did not stop/.test(payload.error))).toBe(true)
  expect(listMonitors().find(monitor => monitor.id === id)?.status).toBe('error')
}, 30_000)
