import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import type { PtySession } from '../types/pty'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'

// session-core resolves compact-links.json at import time. An empty home
// here would write every test's links into the checkout.
const root = await vi.hoisted(async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const os = await vi.importActual<typeof import('node:os')>('node:os')
  return fs.mkdtempSync(path.join(os.tmpdir(), 'switch-transaction-'))
})
const h = vi.hoisted(() => ({
  root,
  fail: '',
  busy: false,
  targetBusy: false,
  events: [] as string[],
  received: [] as string[],
  source: null as PtySession | null,
  onLaunch: null as (() => void) | null,
  onSync: null as (() => void) | null,
  onInterrupt: null as (() => void) | null,
  batches: [] as string[][],
  syncs: 0,
  offline: false,
  inputLimit: null as number | null,
  boundaries: [] as string[],
  userHooks: false,
}))
vi.mock('os', async (original) => {
  const real = await original<typeof import('os')>()
  return { ...real, default: { ...real, homedir: () => h.root }, homedir: () => h.root }
})
vi.mock('./session-settings', async (original) => ({
  ...(await original<typeof import('./session-settings')>()),
  get SESSIONS_BASE() {
    return path.join(h.root, 'sessions')
  },
}))
vi.mock('../engine/engine-enablement', () => ({ engineEnabled: () => true }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (owner: string) => path.join(h.root, owner, 'user'),
  getProjectSyncDir: (owner: string) => path.join(h.root, owner, 'project'),
}))
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('./engine-drivers', () => {
  const make = (id: AgentEngineId): EngineDriver => ({
    id,
    firstPrompt: null,
    resume: 'native',
    nativeCapacity: async () => ({
      windowTokens: null,
      reserveTokens: 20_000,
      requestInputLimitTokens: h.inputLimit,
      compact: 'command',
      automaticCompaction: 'unproven',
      source: 'unavailable',
    }),
    switchEffort: (effort: string) => effort,
    changeSettings: async () => ({ kind: 'applied' }),
    openedNativeId: (s) => s.cliConversationId,
    conversationAssigned: () => h.events.push('assigned'),
    switchTurn: {
      working: (s) => (s === h.source ? h.busy : h.targetBusy),
      interrupt: () => {
        h.events.push('interrupt')
        h.onInterrupt?.()
        h.busy = false
      },
    },
    continuation: {
      budget: { tokens: 100, estimate: (content) => (typeof content === 'string' ? content.length : 0) },
      get openWrite() {
        return h.offline ? ('restart' as const) : undefined
      },
      // Reference ports: test the transaction, not a made-up CLI format.
      sync: async (_target, items, context) => {
        if (context.earlier) h.boundaries.push(context.earlier)
        h.events.push('closed-sync')
        h.batches.push(items.map((i) => i.entry.uuid!))
        expect(core.getAllSessions().filter((s) => s !== h.source)).toHaveLength(0)
        if (h.fail === 'sync') return { kind: 'fallback', reason: 'native_sync_failed' }
        h.received.push(...items.map((i) => i.entry.uuid!))
        return { kind: 'delivered' }
      },
      syncOpen: async (_target, items, context) => {
        if (context.earlier) h.boundaries.push(context.earlier)
        h.events.push('sync')
        h.syncs++
        h.batches.push(items.map((i) => i.entry.uuid!))
        if (h.fail === 'unsupported') return { kind: 'fallback', reason: 'no_native_sync' }
        if (h.fail === 'sync' || (h.fail === 'tail' && h.syncs === 2))
          return { kind: 'fallback', reason: 'native_sync_failed' }
        h.received.push(...items.map((i) => i.entry.uuid!))
        h.onSync?.()
        return { kind: 'delivered' }
      },
    },
    async launch(launch: EngineLaunch) {
      const exits = new Set<() => void>()
      h.events.push('launch')
      h.onLaunch?.()
      if (h.fail === 'launch') throw new Error('target launch failed')
      const session = {
        id: launch.sessionId,
        ws: launch.ws,
        userName: launch.userName,
        tokenId: launch.tokenId,
        settingsDir: launch.settingsDir,
        cwd: launch.config.cwd ?? '',
        state: 'running',
        createdAt: new Date(),
        lastActivityAt: new Date(),
        childSessions: [],
        pendingElicitations: new Map(),
        mcpLog: [],
        registeredTools: [],
        registeredResources: [],
        registeredResourceTemplates: [],
        registeredPrompts: [],
        cliConversationId:
          launch.config.segmentStart?.resume ?? launch.config.resumeConversationId ?? `native-${launch.sessionId}`,
        model: launch.config.model,
        effort: launch.config.effort ?? 'high',
        launchConfig: { ...launch.config, carryRegistrations: undefined },
        conversation: launch.config.conversation,
        pty: {
          pid: 0,
          kill: (signal?: string) =>
            queueMicrotask(() => {
              h.events.push(signal ? 'hard-exit' : 'exit')
              for (const cb of exits) cb()
              launch.host.finalizeExit(launch.sessionId, 0)
            }),
          onExit: (cb: () => void) => {
            exits.add(cb)
            return { dispose: () => exits.delete(cb) }
          },
          write() {},
          resize() {},
        },
      } as unknown as PtySession
      if (h.userHooks) {
        session.bearerHash = 'synced-owner'
        // Exercise real hook registration with a simulated PTY.
        const { registerAntigravityHooks } = await import('../hooks/antigravity-hooks')
        const { registerCodexToolHooks } = await import('../hooks/codex-tool-hooks')
        if (id === 'antigravity') registerAntigravityHooks(session)
        if (id === 'codex') registerCodexToolHooks(session)
      }
      launch.host.register(session)
      return session
    },
  })
  const drivers = (['claude', 'codex', 'antigravity'] as const).map(make)
  return {
    engineDriver: (id: string) => drivers.find((d) => d.id === id)!,
    engineDrivers: () => drivers,
  }
})
import * as core from './session-core'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { pendingNativeDelivery, peekTurnContext } from '../conversation/turn-context'
import { readLogEntries } from '../conversation/log-read'
import { isTurnEntry } from '../conversation/turn-entries'
import { observeSwitchTurn } from './switch-turn'

// A ws WebSocket is an EventEmitter: a client-run hook listens for its close.
const ws = { readyState: 1, send: vi.fn(), close: vi.fn(), once: vi.fn(), off: vi.fn() } as any
const engines = ['claude', 'codex', 'antigravity'] as const
const pairs = engines.flatMap((from) => engines.filter((to) => to !== from).map((to) => ({ from, to })))
beforeEach(() => {
  fs.mkdirSync(h.root, { recursive: true })
  Object.assign(h, {
    fail: '',
    busy: false,
    targetBusy: false,
    events: [],
    received: [],
    source: null,
    onLaunch: null,
    onSync: null,
    onInterrupt: null,
    batches: [],
    syncs: 0,
    offline: false,
    inputLimit: null,
    boundaries: [],
    userHooks: false,
  })
})
afterEach(async () => {
  for (const s of core.getAllSessions()) core.destroySession(s.id, 'explicit_end')
  await new Promise((r) => setTimeout(r, 0))
  core.sessions.clear()
  fs.rmSync(h.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
async function start(engine: AgentEngineId, busy: boolean) {
  const source = await core.createSession(ws, 'tester', 'tid', { engine })
  h.source = source
  h.busy = busy
  const file = nativeTranscriptPath({ settingsDir: source.settingsDir, nativeId: source.cliConversationId })!
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    JSON.stringify({ type: 'user', uuid: 'question', message: { role: 'user', content: 'Question' } }) + '\n',
  )
  h.events = []
  return { source, file }
}

it('switches Claude to Antigravity with a synced user SessionEnd hook', async () => {
  const { getUserSyncDir } = await import('../sync/storage')
  const dir = getUserSyncDir('synced-owner')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({
      hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'true' }] }] },
    }),
  )
  const { source } = await start('claude', false)
  h.userHooks = true
  const result = await core.switchSessionEngine(source.id, { engine: 'antigravity', model: null }, ws, 'tester', 'tid')
  expect(result.session.engine ?? result.session.launchConfig!.engine).toBe('antigravity')
  const { listSession } = await import('../hooks/registry')
  expect(listSession(result.session.id)).toEqual([
    expect.objectContaining({
      event: 'SessionEnd',
      bridgeHook: true,
      source: expect.objectContaining({ kind: 'user' }),
    }),
  ])
  // Avoid waiting for a real remote client receipt in fixture teardown.
  const { clearSession } = await import('../hooks/registry')
  clearSession(result.session.id)
})

it.each(['codex', 'antigravity'] as const)(
  'a switch from %s is usable before the old SessionEnd hook gives its receipt',
  async (from) => {
    const { getUserSyncDir } = await import('../sync/storage')
    const dir = getUserSyncDir('synced-owner')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'sleep 30' }] }] } }),
    )
    h.userHooks = true
    const { source } = await start(from, false)
    const { listSession, clearSession } = await import('../hooks/registry')
    expect(listSession(source.id)).toContainEqual(expect.objectContaining({ event: 'SessionEnd', bridgeHook: true }))
    const to = from === 'codex' ? 'antigravity' : 'codex'
    const began = Date.now()
    const result = await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
    // No receipt arrives in this fixture: waiting for it would take the
    // reattach wait or the SessionEnd budget, never under three seconds.
    expect(Date.now() - began).toBeLessThan(3000)
    expect(result.session.engine ?? result.session.launchConfig!.engine).toBe(to)
    clearSession(source.id)
    clearSession(result.session.id)
  },
)

it.each(['claude', 'codex', 'antigravity'] as const)(
  'asks an idle %s engine to end after the flush and goes on only after its exit',
  async (from) => {
    const to = from === 'claude' ? 'codex' : 'claude'
    const { source } = await start(from, false)
    let exited = false
    const signals: Array<string | undefined> = []
    const order: string[] = []
    const exitCb: Array<() => void> = []
    source.pty = {
      pid: 0,
      kill: (signal?: string) => {
        signals.push(signal)
        order.push('stop_requested')
        setTimeout(() => {
          exited = true
          order.push('old_exited')
          for (const cb of exitCb) cb()
        }, 10)
      },
      onExit: (cb: () => void) => {
        exitCb.push(cb)
        return { dispose() {} }
      },
      write() {},
      resize() {},
    } as unknown as PtySession['pty']
    const result = await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
    order.push('switch_returned')
    expect(signals).toEqual([undefined])
    expect(exited).toBe(true)
    expect(order).toEqual(['stop_requested', 'old_exited', 'switch_returned'])
    const { prepareMs, startMs, deliveryMs, settleMs, retireMs, tailMs, finishMs, totalMs } = result.timings
    expect(retireMs).toBeLessThan(200)
    const phases = [prepareMs, startMs, deliveryMs, settleMs, retireMs, tailMs, finishMs]
    expect(phases.every((ms) => Number.isInteger(ms) && ms >= 0)).toBe(true)
    expect(phases.reduce((sum, ms) => sum + ms, 0)).toBe(totalMs)
    core.destroySession(result.session.id)
  },
)

it.each(['claude', 'codex', 'antigravity'] as const)(
  'waits a second, not the whole pause, for a %s engine whose turn the switch stopped and which ignores the request',
  async (from) => {
    const to = from === 'claude' ? 'codex' : 'claude'
    const { source } = await start(from, true)
    const signals: Array<string | undefined> = []
    const exitCb: Array<() => void> = []
    const hard = process.platform === 'win32' ? undefined : 'SIGKILL'
    // A CLI that ignores the stop request. A Windows console ends on the first one.
    source.pty = {
      pid: 0,
      kill: (signal?: string) => {
        signals.push(signal)
        if (signal === hard) setTimeout(() => exitCb.forEach((cb) => cb()), 10)
      },
      onExit: (cb: () => void) => {
        exitCb.push(cb)
        return { dispose() {} }
      },
      write() {},
      resize() {},
    } as unknown as PtySession['pty']
    const result = await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
    expect(h.events).toContain('interrupt')
    expect(signals).toEqual(hard ? [undefined, hard] : [undefined])
    expect(result.timings.retireMs).toBeLessThan(2000)
    core.destroySession(result.session.id)
  },
)

describe.each(pairs)('staged handoff $from → $to', ({ from, to }) => {
  it.each([false, true])('returns twice with only the missing suffix (smaller target: %s)', async (smaller) => {
    const { source } = await start(from, true)
    h.inputLimit = 40_000
    let current = (await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')).session
    const originalTarget = current.cliConversationId
    const ref = current.conversation!
    for (let cycle = 0; cycle < 2; cycle++) {
      for (const engine of [from, to]) {
        h.source = current
        h.busy = true
        const uuid = `cycle-${cycle}-${engine}`
        fs.appendFileSync(
          unifiedLogPath(ref),
          JSON.stringify({
            type: 'assistant',
            uuid,
            engine: current.launchConfig!.engine,
            sessionId: current.cliConversationId,
            message: { role: 'assistant', content: uuid.padEnd(2_000, '.') },
          }) + '\n',
        )
        if (smaller && engine === to) h.inputLimit = 32_000
        const before = h.received.length
        const result = await core.switchSessionEngine(
          current.id,
          { engine, model: smaller ? 'small' : null },
          ws,
          'tester',
          'tid',
        )
        expect(result.engineNotice).toBeUndefined()
        current = result.session
        // The first native file deliberately has no engine field. A planned
        // return owns its engine even when a legacy row looks like Claude.
        expect(current.engine).toBe(engine)
        expect(current.launchConfig!.engine).toBe(engine)
        if (smaller) expect(current.launchConfig!.model).toBe('small')
        // The transaction also passes switch metadata; native adapters write
        // only portable turns. Count those records, rather than marker UUIDs.
        const log = readLogEntries(unifiedLogPath(ref))
        const turns = new Map(log.filter((i) => isTurnEntry(i.entry)).map((i) => [i.entry.uuid, i.entry]))
        const delivered = h.received.slice(before).filter((id) => turns.has(id))
        expect(delivered).toContain(uuid)
        expect(new Set(delivered).size).toBe(delivered.length)
        expect(delivered).toEqual([uuid])
        expect(delivered.reduce((n, id) => n + Buffer.byteLength(String(turns.get(id)!.message!.content)), 0)).toBe(
          2_000,
        )
        expect(log.filter((i) => i.entry.uuid === uuid)).toHaveLength(1)
      }
    }
    expect(current.cliConversationId).toBe(originalTarget)
  })
  it.each([0.5, 1, 3])(
    'accepts %s× capacity without a source model turn, with the same visible boundary',
    async (ratio) => {
      const { source, file } = await start(from, true)
      h.inputLimit = 28_000 // Compacts at 8,000, after the driver-declared reserve; a new session starts with half.
      fs.writeFileSync(
        file,
        Array.from({ length: ratio * 4 }, (_, i) =>
          JSON.stringify({
            type: i % 2 ? 'assistant' : 'user',
            uuid: `row-${i}`,
            timestamp: `2026-12-01T00:00:${String(i).padStart(2, '0')}Z`,
            message: { role: i % 2 ? 'assistant' : 'user', content: String(i).padEnd(1_000, '.') },
          }),
        ).join('\n') + '\n',
      )
      const result = await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
      const log = readLogEntries(unifiedLogPath(result.session.conversation!))
      const switchIds = new Set(
        log.filter((i) => (i.entry as { subtype?: string }).subtype === 'engine_switch').map((i) => i.entry.uuid),
      )
      expect(switchIds.size).toBe(1)
      expect(h.events.indexOf('sync')).toBeLessThan(h.events.indexOf('interrupt'))
      expect(h.received.filter((id) => !switchIds.has(id))).toEqual(
        Array.from({ length: ratio > 1 ? 3 : ratio * 4 }, (_, i) => `row-${ratio > 1 ? 9 + i : i}`),
      )
      expect(h.received.some((id) => switchIds.has(id))).toBe(true)
      const boundaries = log.filter(
        (i) => i.entry.type === 'system' && (i.entry as { subtype?: string }).subtype === 'history_boundary',
      )
      if (ratio > 1) {
        expect(h.boundaries).toHaveLength(1)
        expect(boundaries.map((i) => i.entry.content)).toEqual(h.boundaries)
        expect(h.boundaries[0]).toContain('9 earlier messages')
      } else expect(boundaries).toHaveLength(0)
      expect(log.filter((i) => i.entry.type === 'user' || i.entry.type === 'assistant')).toHaveLength(ratio * 4)
    },
  )
  it('does not close an unchanged prepared file session', async () => {
    const { source, file } = await start(from, false)
    fs.writeFileSync(file, '')
    h.offline = true
    await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
    expect(h.events.filter((e) => e === 'launch')).toHaveLength(1)
  })
  it.each(['launch', 'interrupt'] as const)('bounds growth at %s without losing the archive', async (moment) => {
    const { source, file } = await start(from, true)
    h.inputLimit = 28_000
    h.offline = true
    const grow = () => {
      h.onLaunch = null
      fs.appendFileSync(
        file,
        Array.from({ length: 3 }, (_, i) =>
          JSON.stringify({
            type: 'assistant',
            uuid: `growth-${i}`,
            message: { role: 'assistant', content: String(i).padEnd(2_000, '.') },
          }),
        ).join('\n') + '\n',
      )
    }
    if (moment === 'launch') h.onLaunch = grow
    else h.onInterrupt = grow
    const result = await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
    expect(result.engineNotice).toBeUndefined()
    const log = readLogEntries(unifiedLogPath(result.session.conversation!))
    const switchIds = new Set(
      log.filter((i) => (i.entry as { subtype?: string }).subtype === 'engine_switch').map((i) => i.entry.uuid),
    )
    expect((h.batches.at(-1) ?? []).filter((id) => !switchIds.has(id))).toEqual(['growth-2'])
    expect(h.boundaries.at(-1)).toContain('3 earlier messages')
    expect(log.filter((i) => i.entry.type === 'user' || i.entry.type === 'assistant').map((i) => i.entry.uuid)).toEqual(
      ['question', 'growth-0', 'growth-1', 'growth-2'],
    )
    expect(
      log
        .filter((i) => i.entry.type === 'system' && (i.entry as { subtype?: string }).subtype === 'history_boundary')
        .at(-1)?.entry.content,
    ).toBe(h.boundaries.at(-1))
    expect(h.events.indexOf('sync')).toBeLessThan(h.events.indexOf('interrupt'))
  })
  it.each([false, true])(
    'keeps a failed final append pending without a hidden user turn (file port: %s)',
    async (offline) => {
      const { source, file } = await start(from, true)
      h.offline = offline
      h.onInterrupt = () => {
        fs.appendFileSync(
          file,
          JSON.stringify({
            type: 'assistant',
            uuid: 'pending-tail',
            message: { role: 'assistant', content: 'Last shown text' },
          }) + '\n',
        )
        h.fail = 'sync'
      }
      const result = await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
      expect(result.engineNotice).toContain('sending is paused')
      expect(core.getSession(result.session.id)).toBe(result.session)
      expect(pendingNativeDelivery(result.session.conversation!)).toBe(true)
      expect(peekTurnContext(result.session.conversation!)).toBeNull()
      expect(
        readLogEntries(unifiedLogPath(result.session.conversation!)).filter((i) => i.entry.uuid === 'pending-tail'),
      ).toHaveLength(1)
      const conversation = result.session.conversation!
      core.destroySession(result.session.id, 'explicit_end')
      await new Promise((resolve) => setTimeout(resolve, 0))
      h.fail = ''
      h.onLaunch = null
      h.onInterrupt = null
      h.events = []
      const resumed = await core.createSession(ws, 'tester', 'tid', {
        conversation,
        resumeConversationId: conversation.id,
        engine: to,
      })
      expect(resumed.conversation).toEqual(conversation)
      expect(pendingNativeDelivery(conversation)).toBe(false)
      expect(h.received.filter((id) => id === 'pending-tail')).toHaveLength(1)
      expect(h.events.indexOf('closed-sync')).toBeLessThan(h.events.indexOf('launch'))
    },
  )
  it('drains native writes made during the final interruption', async () => {
    const { source, file } = await start(from, true)
    h.offline = true
    h.onInterrupt = () =>
      fs.appendFileSync(
        file,
        JSON.stringify({
          type: 'assistant',
          uuid: 'interrupt-tail',
          message: { role: 'assistant', content: 'Last native write' },
        }) + '\n',
      )
    const result = await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
    expect(
      readLogEntries(unifiedLogPath(result.session.conversation!)).filter((i) => i.entry.uuid === 'interrupt-tail'),
    ).toHaveLength(1)
    expect(h.received.filter((id) => id === 'interrupt-tail')).toHaveLength(1)
  })
  it('keeps a tool call with its image result across the startup cut', async () => {
    const { source, file } = await start(from, true)
    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        uuid: 'call',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'read-image', name: 'mcp__bridge__Read', input: { file_path: '/image.png' } },
          ],
        },
      }) + '\n',
    )
    h.onInterrupt = () =>
      fs.appendFileSync(
        file,
        JSON.stringify({
          type: 'user',
          uuid: 'image-result',
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'read-image',
                content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'cGl4ZWxz' } }],
              },
            ],
          },
        }) + '\n',
      )
    await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
    expect(h.batches.some((ids) => ids.includes('call') && ids.includes('image-result'))).toBe(true)
    expect(h.received.filter((id) => id === 'call')).toHaveLength(1)
  })
  it('does not interrupt the source when the manifest cannot be committed', async () => {
    const { source } = await start(from, true)
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('disk unavailable')
    })
    try {
      await expect(
        core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid'),
      ).rejects.toThrow('disk unavailable')
      expect(h.events).not.toContain('interrupt')
      expect(h.busy).toBe(true)
      expect(core.getSession(source.id)).toBe(source)
    } finally {
      rename.mockRestore()
    }
  })
  it('keeps the working source when the target cannot accept native history', async () => {
    const { source } = await start(from, true)
    ws.send.mockClear()
    h.fail = 'unsupported'
    await expect(core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')).rejects.toThrow(
      'could not accept the conversation',
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    const leaked = ws.send.mock.calls
      .map(([raw]: [string]) => JSON.parse(raw))
      .filter((frame: { type?: string }) => frame.type === 'session:closed' || frame.type === 'session:exit')
    expect(leaked).toEqual([])
    expect(h.events).not.toContain('interrupt')
    expect(core.getSession(source.id)).toBe(source)
    expect(h.busy).toBe(true)
  })
  it.each([false, true])('closes and reopens the same file writer (busy: %s)', async (busy) => {
    const { source } = await start(from, true)
    h.targetBusy = busy
    const id = 'file-tail'
    h.offline = true
    h.onLaunch = () =>
      observeSwitchTurn({
        type: 'streaming:entry',
        sessionId: source.id,
        entry: { type: 'assistant', uuid: id, message: { id, role: 'assistant', content: 'Shown file tail' } },
      })
    const result = await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
    expect(h.events.filter((e) => e === 'launch')).toHaveLength(2)
    expect(h.events).not.toContain('sync')
    expect(h.events).toContain('exit')
    expect(h.events.indexOf('exit')).toBeLessThan(h.events.indexOf('closed-sync'))
    expect(h.events.indexOf('closed-sync')).toBeLessThan(h.events.indexOf('interrupt'))
    expect(result.session.cliConversationId).toBe(result.session.launchConfig?.segmentStart?.resume)
    expect(h.received.filter((id) => id === 'question')).toHaveLength(1)
    expect(
      readLogEntries(unifiedLogPath(result.session.conversation!)).filter((i) => i.entry.type === 'assistant'),
    ).toHaveLength(1)
  })
  it('keeps the running answer on late delivery failure', async () => {
    const { source } = await start(from, true)
    h.onLaunch = () =>
      observeSwitchTurn({
        type: 'streaming:entry',
        sessionId: source.id,
        entry: {
          type: 'assistant',
          uuid: 'late',
          message: { id: 'late', role: 'assistant', content: 'Shown during startup' },
        },
      })
    h.fail = 'tail'
    await expect(
      core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid'),
    ).rejects.toThrow()
    expect(h.syncs).toBe(2)
    expect(h.events).not.toContain('interrupt')
    expect(h.busy).toBe(true)
    expect(core.getAllSessions()).toEqual([source])
  })
  it('keeps the turn when the target exits during initial delivery', async () => {
    const { source } = await start(from, true)
    h.onSync = () => {
      for (const session of core.getAllSessions())
        if (session !== source) core.destroySession(session.id, 'explicit_end')
    }
    await expect(core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')).rejects.toThrow(
      'target engine exited',
    )
    expect(h.busy).toBe(true)
    expect(h.events).not.toContain('interrupt')
    expect(core.getAllSessions()).toEqual([source])
  })
  it.each([false, true])('keeps the source intact on target failure (busy=%s)', async (busy) => {
    for (const failure of ['launch', 'sync']) {
      const { source, file } = await start(from, busy)
      h.fail = failure
      await expect(
        core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid'),
      ).rejects.toThrow()
      expect(core.getSession(source.id)).toBe(source)
      expect(source.isRestarting).toBeFalsy()
      expect(h.busy).toBe(busy)
      expect(h.events).not.toContain('interrupt')
      expect(h.events).not.toContain('assigned')
      expect(source.conversation).toBeUndefined()
      // The old writer can still append after rejection.
      fs.appendFileSync(
        file,
        JSON.stringify({ type: 'assistant', uuid: failure, message: { role: 'assistant', content: 'still running' } }) +
          '\n',
      )
      expect(core.getAllSessions()).toEqual([source])
      core.destroySession(source.id, 'explicit_end')
      await new Promise((r) => setTimeout(r, 0))
      h.fail = ''
    }
  })
  it.each([false, true])('accepts history before interrupt and drains startup text once (busy=%s)', async (busy) => {
    const { source } = await start(from, busy)
    h.onLaunch = () =>
      observeSwitchTurn({
        type: 'streaming:entry',
        sessionId: source.id,
        entry: {
          type: 'assistant',
          uuid: 'shown-during-start',
          message: {
            id: 'msg-start',
            role: 'assistant',
            content: [{ type: 'text', text: 'Shown while the target starts' }],
          },
        },
      })
    const { session } = await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
    expect(h.events.indexOf('launch')).toBeLessThan(h.events.indexOf('sync'))
    if (busy) expect(h.events.indexOf('sync')).toBeLessThan(h.events.indexOf('interrupt'))
    else expect(h.events).not.toContain('interrupt')
    const shown = readLogEntries(unifiedLogPath(session.conversation!)).filter((i) => i.entry.type === 'assistant')
    expect(shown).toHaveLength(1)
    expect(h.received.filter((id) => id === shown[0]!.entry.uuid)).toHaveLength(1)
    expect(h.received.filter((id) => id === 'question')).toHaveLength(1)
    expect(core.getSession(source.id)).toBeUndefined()
  })
})

it('attaches the transcript of an engine restarted in place after a switch (model change)', async () => {
  const { source } = await start('claude', false)
  const agy = (await core.switchSessionEngine(source.id, { engine: 'antigravity', model: null }, ws, 'tester', 'tid'))
    .session
  expect(agy.launchConfig?.deferTranscript).toBe(true)
  const low = { model: 'claude-opus-5-5-low', effort: null }
  const restarted = await core.restartWithSettings(agy.id, low, ws, 'tester', 'tid')
  // A deferred transcript is attached only by a switch commit; a restart has none.
  expect(restarted.launchConfig).toMatchObject({ deferTranscript: undefined, segmentStart: undefined })
})

it('gives an engine back the effort it had in this chat, not the level another engine ran on', async () => {
  const { source } = await start('claude', false)
  expect(source.effort).toBe('high')
  const agy = (await core.switchSessionEngine(source.id, { engine: 'antigravity', model: null }, ws, 'tester', 'tid'))
    .session
  // The chat picks a low variant of an Antigravity model (agy names effort in its model ids).
  agy.effort = 'low'
  const back = await core.switchSessionEngine(agy.id, { engine: 'claude', model: null }, ws, 'tester', 'tid')
  expect(back.session.effort).toBe('high')
  // An engine new to the chat still starts on the level the chat shows.
  const codex = await core.switchSessionEngine(back.session.id, { engine: 'codex', model: null }, ws, 'tester', 'tid')
  expect(codex.session.effort).toBe('high')
})

it('restores the running chat after EIO recording its new model and accepts a retry', async () => {
  const { source } = await start('claude', false)
  const { session } = await core.switchSessionEngine(
    source.id,
    { engine: 'antigravity', model: null },
    ws,
    'tester',
    'tid',
  )
  const switching = await import('./model-switch-record')
  const failure = vi
    .spyOn(switching, 'recordRestartModelSwitch')
    .mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }))
  const chosen = { model: 'claude-opus-5-5-low', effort: null }
  const err = await core.restartWithSettings(session.id, chosen, ws, 'tester', 'tid').catch((error) => error)
  failure.mockRestore()
  expect(err.message).toMatch(/retry/i)
  expect(err.restored).toBeTruthy()
  expect(core.getSession(err.restored.id)).toBe(err.restored)
  const next = await core.restartWithSettings(err.restored.id, chosen, ws, 'tester', 'tid')
  expect(core.getSession(next.id)).toBe(next)
})

it.each(['deliver', 'manifest'])('removes a marker if %s fails before the undo hook is returned', async (stage) => {
  const { source } = await start('claude', false)
  const { session } = await core.switchSessionEngine(
    source.id,
    { engine: 'antigravity', model: null },
    ws,
    'tester',
    'tid',
  )
  const file = unifiedLogPath(session.conversation!)
  const before = fs.readFileSync(file)
  const native = await import('./model-switch-native')
  const manifests = await import('../conversation/manifest')
  const { recordRestartModelSwitch } = await import('./model-switch-record')
  const delivery = vi.spyOn(native, 'deliverSwitchNative')
  const save = vi.spyOn(manifests, 'saveManifest')
  if (stage === 'deliver') delivery.mockRejectedValueOnce(new Error('EIO'))
  else {
    delivery.mockResolvedValueOnce(true)
    save.mockImplementationOnce(() => {
      throw new Error('EIO')
    })
  }
  try {
    await expect(recordRestartModelSwitch(session, 'before', 'after')).rejects.toThrow('EIO')
    expect(fs.readFileSync(file)).toEqual(before)
  } finally {
    delivery.mockRestore()
    save.mockRestore()
  }
})
