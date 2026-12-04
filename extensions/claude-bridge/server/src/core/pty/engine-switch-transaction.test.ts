import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import type { PtySession } from './types'
import type { AgentEngineId } from '../../shared/agent-events'

const h = vi.hoisted(() => ({
  root: '',
  fail: '',
  busy: false,
  events: [] as string[],
  received: [] as string[],
  source: null as PtySession | null,
  onLaunch: null as (() => void) | null,
  onSync: null as (() => void) | null,
  syncs: 0,
  offline: false,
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
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('./engine-drivers', () => {
  const make = (id: AgentEngineId): EngineDriver => ({
    id,
    resume: 'native',
    switchEffort: () => undefined,
    changeSettings: async () => ({ kind: 'applied' }),
    openedNativeId: (s) => s.cliConversationId,
    conversationAssigned: () => h.events.push('assigned'),
    switchTurn: {
      working: (s) => s === h.source && h.busy,
      interrupt: () => {
        h.events.push('interrupt')
        h.busy = false
      },
    },
    continuation: {
      get openWrite() {
        return h.offline ? ('restart' as const) : undefined
      },
      // Reference ports: test the transaction, not a made-up CLI format.
      sync: async (_target, items) => {
        h.events.push('closed-sync')
        expect(core.getAllSessions().filter((s) => s !== h.source)).toHaveLength(0)
        h.received.push(...items.map((i) => i.entry.uuid!))
        return { kind: 'delivered' }
      },
      syncOpen: async (_target, items) => {
        h.events.push('sync')
        h.syncs++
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
        cliConversationId: launch.config.segmentStart?.resume ?? `native-${launch.sessionId}`,
        model: launch.config.model,
        effort: 'high',
        launchConfig: { ...launch.config, carryRegistrations: undefined },
        conversation: launch.config.conversation,
        pty: {
          pid: 0,
          kill: () =>
            queueMicrotask(() => {
              for (const cb of exits) cb()
              launch.host.finalizeExit(launch.sessionId, 0)
            }),
          onExit: (cb: () => void) => {
            exits.add(cb)
            return {
              dispose() {
                exits.delete(cb)
              },
            }
          },
          write() {},
          resize() {},
        },
      } as unknown as PtySession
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
import { nativeTranscriptPath, unifiedLogPath } from '../conversation/conversation'
import { readLogEntries } from '../conversation/unified-log'
import { observeSwitchTurn } from './switch-turn'

const ws = { readyState: 1, send: vi.fn(), close: vi.fn() } as any
const engines = ['claude', 'codex', 'antigravity'] as const
const pairs = engines.flatMap((from) => engines.filter((to) => to !== from).map((to) => ({ from, to })))
beforeEach(() => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-transaction-'))
  Object.assign(h, {
    fail: '',
    busy: false,
    events: [],
    received: [],
    source: null,
    onLaunch: null,
    onSync: null,
    syncs: 0,
    offline: false,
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

describe.each(pairs)('staged handoff $from → $to', ({ from, to }) => {
  it('closes a file writer, appends assistant history and reopens the same native session', async () => {
    const { source } = await start(from, true)
    h.offline = true
    h.onLaunch = () =>
      observeSwitchTurn({
        type: 'streaming:entry',
        sessionId: source.id,
        entry: {
          type: 'assistant',
          uuid: 'file-tail',
          message: { id: 'file-tail', role: 'assistant', content: 'Shown file tail' },
        },
      })
    const result = await core.switchSessionEngine(source.id, { engine: to, model: null }, ws, 'tester', 'tid')
    expect(h.events.filter((e) => e === 'launch')).toHaveLength(2)
    expect(h.events).not.toContain('sync')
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
