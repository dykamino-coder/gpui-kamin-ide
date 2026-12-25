import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: (..._args: unknown[]) => {} }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { pageHostOf, settle, submissionsFor } from './bridge-host.test-support'

// A KaminIDE chat panel opened or reloaded after the fact gets the latest
// state of every chat back, as a browser view does at workspace:sync: what
// it is doing, its usage, its title, MCP calls still waiting, whether it can
// take a message. Before, only the list, the transcript and the questions came
// back; "working", limits and the title stayed wrong until the next event.

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-latest-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

async function chatHost() {
  const { host, attach, file } = pageHostOf()
  const { seen, say } = attach()
  file({ submissions: await submissionsFor((channel, ...args) => host.broadcast(channel, ...args), dir) })
  const reload = async () => {
    seen.length = 0
    await say({ kind: 'send', channel: 'jsonl:request-replay', args: [] })
    await settle()
  }
  return { host, seen, reload }
}

it('a reloaded chat gets back the latest activity, usage, title and waiting MCP calls', async () => {
  const f = await chatHost()
  f.host.broadcast('session:activity', 'tab', { state: 'idle' })
  f.host.broadcast('session:activity', 'tab', { state: 'working' })
  f.host.broadcast('session:usage', 'tab', { contextPercent: 40 })
  f.host.broadcast('session:title', 'tab', 'Fix the parser')
  f.host.broadcast('mcp-activity', 'tab', {
    requestId: 'r1',
    status: 'pending',
  })
  f.host.broadcast('mcp-activity', 'tab', {
    requestId: 'r2',
    status: 'pending',
  })
  f.host.broadcast('mcp-activity', 'tab', { requestId: 'r2', status: 'done' })
  await f.reload()
  const of = (channel: string) => f.seen.filter((frame) => frame.channel === channel).map((frame) => frame.args)
  expect(of('session:activity')).toEqual([['tab', { state: 'working' }]])
  expect(of('session:usage')).toEqual([['tab', { contextPercent: 40 }]])
  expect(of('session:title')).toEqual([['tab', 'Fix the parser']])
  expect(of('mcp-activity')).toEqual([['tab', { requestId: 'r1', status: 'pending' }]])

  f.host.broadcast('tab:closed', 'tab')
  await f.reload()
  expect(
    f.seen.filter((frame) => frame.args[0] === 'tab' && frame.channel.startsWith('session:')),
    'a closed chat has no state left',
  ).toEqual([])
})
