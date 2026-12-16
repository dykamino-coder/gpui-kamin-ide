import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, test } from 'vitest'
import { createHomeGuard } from '../../../packages/test-support/home-guard.mjs'
import { homeEnvironment, providerHomeKeys } from '../../../packages/test-support/home-env.mjs'
import { stopRecordedRelays } from '../../test-support/fake-relays'

const roots: string[] = []
function temporary() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-home-check-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

test('server cwd-derived state stays inside its isolated home before imports', () => {
  expect(process.cwd()).toBe(os.homedir())
  expect(path.isAbsolute(process.cwd())).toBe(true)
})

test('home sentinel detects additions, changes and removals using metadata', () => {
  const home = temporary()
  const dir = path.join(home, '.claude')
  fs.mkdirSync(dir)
  const file = path.join(dir, 'fixture')
  fs.writeFileSync(file, 'synthetic')
  const unchanged = createHomeGuard(home)
  expect(unchanged).not.toThrow()
  fs.utimesSync(file, 1, 1)
  expect(unchanged).toThrow('Bridge home sentinel')
  const removal = createHomeGuard(home)
  fs.rmSync(file)
  expect(removal).toThrow('Bridge home sentinel')
  const addition = createHomeGuard(home)
  fs.writeFileSync(file, '')
  expect(addition).toThrow('Bridge home sentinel')
}, 60000)

test('preload isolates import-time paths, overrides and child environments, then cleans up', () => {
  const launchHome = temporary()
  const setup = new URL('../../../packages/test-support/setup.mjs', import.meta.url).href
  const source = `
    import os from 'node:os'; import fs from 'node:fs';
    import {spawnSync} from 'node:child_process';
    import {Worker} from 'node:worker_threads'; import {once} from 'node:events';
    const home = os.homedir();
    const child = spawnSync(process.execPath, ['-p', 'require("node:os").homedir()'], {encoding:'utf8', windowsHide:true});
    const workerSource = 'import ${JSON.stringify(setup)}; import {parentPort} from "node:worker_threads"; import os from "node:os"; parentPort.postMessage(os.homedir());';
    const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(workerSource)), {execArgv:[]});
    const [[workerHome]] = await Promise.all([once(worker, 'message'), once(worker, 'exit')]);
    const env = Object.fromEntries(${JSON.stringify([...Object.keys(homeEnvironment('unused')), ...providerHomeKeys])}
      .map(key => [key, process.env[key]]));
    console.log(JSON.stringify({home, env, workerHome, workerExists:fs.existsSync(workerHome), child:child.stdout.trim(), entries:fs.readdirSync(home)}));
  `
  const result = spawnSync(process.execPath, ['--import', setup, '--input-type=module', '-e', source], {
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      ...homeEnvironment(launchHome),
      ...Object.fromEntries(providerHomeKeys.map((k) => [k, launchHome])),
    },
  })
  expect(result.status, result.stderr).toBe(0)
  const report = JSON.parse(result.stdout)
  expect(report.home).not.toBe(launchHome)
  expect(report.child).toBe(report.home)
  expect(report.workerHome).not.toBe(report.home)
  expect(report.workerExists).toBe(false)
  expect(report.entries).toEqual(['.run', '.tmp'])
  for (const [key, value] of Object.entries(homeEnvironment(report.home))) expect(report.env[key]).toBe(value)
  for (const key of providerHomeKeys) expect(report.env[key]).toBeUndefined()
  expect(fs.existsSync(report.home)).toBe(false)
  expect(fs.readdirSync(launchHome)).toEqual([])
})

test('home sentinel ignores unrelated trees and does not follow directory junctions', () => {
  const home = temporary()
  const outside = temporary()
  fs.mkdirSync(path.join(home, '.claude'))
  fs.symlinkSync(outside, path.join(home, '.claude', 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  const unchanged = createHomeGuard(home)
  fs.writeFileSync(path.join(outside, 'fixture'), 'synthetic')
  fs.writeFileSync(path.join(home, 'unrelated'), 'synthetic')
  expect(unchanged).not.toThrow()
}, 60000)

test('Node test coordinator keeps one guardian alive across isolated test files', () => {
  const root = temporary()
  const fixture = path.join(root, 'fixture.test.mjs')
  fs.writeFileSync(
    fixture,
    `import os from 'node:os';
     console.log('HOME_REPORT ' + JSON.stringify({
       pid:process.pid, guardian:process.env.BRIDGE_TEST_HOME_GUARD_PID, home:os.homedir()
     }));`,
  )
  const launcher = new URL('../../../packages/test-support/run-node-tests.mjs', import.meta.url)
  const result = spawnSync(process.execPath, [fileURLToPath(launcher), '--test', fixture], {
    env: process.env,
    encoding: 'utf8',
    windowsHide: true,
  })
  expect(result.status, result.stderr).toBe(0)
  const observed = JSON.parse(result.stdout.match(/HOME_REPORT (\{.*\})/)![1]!)
  expect(observed.guardian).toBe(process.env.BRIDGE_TEST_HOME_GUARD_PID)
  expect(Number(observed.guardian)).not.toBe(observed.pid)
  expect(fs.existsSync(observed.home)).toBe(false)
})

test('relay teardown accepts an empty ledger while its writer has not written the PID', async () => {
  const root = temporary()
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    windowsHide: true,
    stdio: 'ignore',
    env: process.env,
  })
  const exited = once(child, 'exit')
  try {
    fs.writeFileSync(path.join(root, `fake-relay-${child.pid}.pid`), '')
    await stopRecordedRelays(root)
    await exited
  } finally {
    child.kill()
  }
})
