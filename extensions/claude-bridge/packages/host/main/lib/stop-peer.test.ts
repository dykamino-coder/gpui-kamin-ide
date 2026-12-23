import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { stdioLaunch } from '../mcp/transports/stdio-launch'
import { stopPeer } from './stop-peer'

const folders: string[] = []
const servers: number[] = []
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }

afterEach(() => {
  for (const pid of servers.splice(0)) if (alive(pid)) process.kill(pid)
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

/** Starts `source` behind a launcher, the way `npx` starts a connector. */
async function launched(source: string): Promise<{ peer: ChildProcess; pid: number }> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-peer-'))
  folders.push(folder)
  const script = path.join(folder, 'server.cjs')
  fs.writeFileSync(script, `process.stdout.write(process.pid + '\\n');${source}`)
  const windows = process.platform === 'win32'
  const launcher = path.join(folder, windows ? 'launch.cmd' : 'launch.sh')
  fs.writeFileSync(launcher, windows ? `@"${process.execPath}" "${script}"\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`, { mode: 0o755 })
  const launch = stdioLaunch(launcher, [], folder, process.env)
  const peer = spawn(launch.command, launch.args, { windowsHide: true, windowsVerbatimArguments: launch.windowsVerbatimArguments })
  const [line] = await once(peer.stdout!, 'data')
  const pid = Number(String(line))
  servers.push(pid)
  return { peer, pid }
}

it('ends the server behind a launcher even when it ignores the end of its input', async () => {
  const { peer, pid } = await launched('process.stdin.resume(); setInterval(() => {}, 1000)')
  expect(alive(pid)).toBe(true)
  stopPeer(peer)
  await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false)
}, 30_000)

it.runIf(process.platform === 'win32')('lets a server that ends with its input finish its own work first', async () => {
  const { peer, pid } = await launched(
    `process.stdin.resume().on('end', () => { require('node:fs').writeFileSync(__filename + '.done', ''); process.exit(0) })`)
  const done = path.join(folders[0]!, 'server.cjs.done')
  stopPeer(peer)
  await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false)
  expect(fs.existsSync(done)).toBe(true)
}, 30_000)
