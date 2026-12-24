import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { collectHookResult } from '@kamin/bridge-host/hook-process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { state, port, createChat, say, claudeMonitor } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'

vi.stubEnv('BRIDGE_SYNC_BASE', path.join(state.home, 'startup-sync'))
// The runtime image sets NODE_ENV=production, which disables the fake CLIs.
vi.stubEnv('NODE_ENV', 'test')
vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
vi.stubEnv('BRIDGE_FAKE_CLI_HOME', state.home)
vi.mock('../engine/engine-enablement', async (original) => ({
  ...(await original<typeof import('../engine/engine-enablement')>()),
  engineEnabled: () => true,
}))
const agyHome = path.join(state.home, 'antigravity-home')
vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', agyHome)
const token = path.join(agyHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
fs.mkdirSync(path.dirname(token), { recursive: true })
fs.writeFileSync(token, 'fake-token')
afterAll(() => {
  vi.unstubAllEnvs()
})

it.each(['codex', 'claude', 'antigravity'] as const)(
  '%s accepts its first prompt after a missing SessionStart script with another chat active',
  async (engine) => {
    const { getProjectSyncDir, getUserSyncDir } = await import('../sync/storage')
    const owner = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
    // The cwd is repeated in the session-directory name; leave native Windows
    // APIs room for the staging directory beneath the isolated worker home.
    const cwd = path.join(state.home, String(['codex', 'claude', 'antigravity'].indexOf(engine)))
    const project = getProjectSyncDir(owner, cwd)
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(project, { recursive: true })
    const missing = path.join(cwd, 'missing-startup.cjs')
    const hook = { type: 'command', host: 'local', command: process.execPath, args: [missing] }
    fs.writeFileSync(path.join(project, 'codex-tool-hooks.json'), '[]')
    const user = getUserSyncDir(owner)
    fs.mkdirSync(user, { recursive: true })
    fs.writeFileSync(path.join(user, 'settings.json'), '{}')
    const a = await Client.open(port)
    const b = await Client.open(port)
    const other = await createChat(b, { engine: 'codex', cwd: state.home })
    expect(other.type).toBe('session:created')
    fs.writeFileSync(path.join(user, 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [hook] }] } }))
    claudeMonitor.record({ loggedIn: true })
    fs.writeFileSync(path.join(project, 'plugins.json'), '{}')
    const start = performance.now()
    let promptMs: number | undefined
    a.ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw))
      if (frame.type === 'session:activity' && frame.promptReady) promptMs ??= Math.round(performance.now() - start)
    })
    const created = await createChat(a, { engine, cwd, codexHookProtocol: 1 })
    expect(created.type, created.message ?? created.error).toBe('session:created')
    const ready = performance.now() - start
    const { getSession } = await import('./session-core')
    expect(getSession(created.sessionId)?.engine).toBe(engine)
    const frame = await a.next((f) => f.type === 'hook:execute' && f.event === 'SessionStart', 3000)
    expect(frame.args).toEqual([missing])
    const startedAt = Date.now()
    const proc = spawn(process.execPath, frame.args, { cwd, detached: process.platform !== 'win32', windowsHide: true })
    const result = await collectHookResult(proc, frame.payload, startedAt, 2000)
    expect(result.outcome).toBe('error')
    expect(result.stderr).toContain('MODULE_NOT_FOUND')
    // A late receipt for A must not stall the newly selected B or route its reply into A.
    await say(b, 'beta-start', 'first-b')
    a.send({
      type: 'hook:response',
      requestId: frame.requestId,
      result,
    })
    const sent = performance.now()
    await say(a, 'alpha-start', 'first-a')
    const receiptMs = Math.round(performance.now() - sent)
    const reply = {
      codex: 'echo: alpha-start',
      claude: 'Synthetic response.',
      antigravity: 'Fake response: alpha-start',
    }
    await Promise.all([
      a.entry((e) => text(e).startsWith(reply[engine]), 3000),
      b.entry((e) => text(e).startsWith('echo: beta-start'), 3000),
    ])
    const warnings = a.frames
      .filter((f) => f.type === 'jsonl:entries')
      .flatMap((f) => f.entries)
      .filter((e) => e.type === 'system' && e.content?.includes('A startup file or dependency was not found'))
    // A history replay may repeat the live frame. The webview keys rows by UUID.
    expect(warnings[0]?.uuid).toBeTruthy()
    expect(new Set(warnings.map((e) => e.uuid)).size).toBe(1)
    expect(a.frames.filter((f) => f.type === 'hook:execute' && f.event === 'SessionStart')).toHaveLength(1)
    expect(warnings[0].content).not.toContain(missing)
    expect(promptMs).toBeDefined()
    expect(promptMs!).toBeLessThan(3000)
    expect(receiptMs).toBeLessThan(1500)
    if (process.env.BRIDGE_STARTUP_TIMINGS)
      console.log({
        engine,
        createdMs: Math.round(ready),
        receiptMs,
        promptMs,
        durationMs: result.durationMs,
        bothRepliesMs: Math.round(performance.now() - start),
      })
    // Nothing of one chat is routed into the other. The owner's session tree
    // lists every chat of both clients by its title (the first prompt), so it
    // is the one frame that names both.
    const routed = (client: Client) => JSON.stringify(client.frames.filter((f) => f.type !== 'session:tree-update'))
    expect(routed(a)).not.toContain('beta-start')
    expect(routed(b)).not.toContain('alpha-start')
    expect(performance.now() - start).toBeLessThan(5000)
  },
  12000,
)
