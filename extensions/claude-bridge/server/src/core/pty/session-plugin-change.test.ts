import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import { acceptCommandReport } from './commands'
import { commandsChanged } from './commands-change'
import { noteScheduledWakeups } from './scheduled-wakeup'
import { sessions } from './session-core'
import { registerHibernationHandle, SCHEDULED_WAKEUP_MARGIN_MS } from './session-hibernation'
import { pendingMcpCalls } from './session-mcp-call'
import { comparePlugins, launchWithPlugins, pluginConsumers, pluginsPending } from './session-plugin-change'
import { sessionPolicyChanged } from './session-use'

vi.mock('./session-core', () => ({ sessions: new Map() }))
vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('./mcp-call-report', () => ({ reconcileReportedCalls: vi.fn(), holdForPerson: vi.fn() }))
vi.mock('./mcp-tasks', () => ({ mcpTasks: { hasWorkingOwner: () => false } }))
vi.mock('./session-cli-control', () => ({ sessionCliControl: () => ({ liveWork: () => null }) }))

const close: (() => void)[] = []
const tick = () => vi.advanceTimersByTime(1)
beforeEach(() => {
  vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '0')
  vi.useFakeTimers()
})
afterEach(() => {
  for (const off of close.splice(0)) off()
  sessions.clear()
  pendingMcpCalls.clear()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

function publish(generation = 'new') {
  for (const item of pluginConsumers('owner', undefined, sessions.values())) comparePlugins(item, generation)
}

async function open(id = 'chat', beforeRegister?: () => void, pluginsAtLaunch = true) {
  const session = {
    id,
    state: 'running',
    childSessions: [],
    pendingElicitations: new Map(),
    lastActivityAt: new Date(),
    ws: {},
    agentInput: { liveWork: () => null },
  } as unknown as PtySession
  const driver = {
    userConfiguration: { pluginsAtLaunch },
    launch: async (launch: EngineLaunch) => {
      launch.pluginsLinked?.('old')
      beforeRegister?.()
      sessions.set(id, session)
      return session
    },
  } as EngineDriver
  await launchWithPlugins(driver, { sessionId: id, config: { bearerHash: 'owner' } } as EngineLaunch)
  const hibernate = vi.fn(() => true)
  const pluginWait = vi.fn()
  close.push(registerHibernationHandle({ awakeSessionId: () => id, hibernate, pluginWait }))
  tick()
  return { session, hibernate, pluginWait }
}

const shell = (session: PtySession, running: boolean) =>
  acceptCommandReport(session, {
    calls: [],
    shells: [{ id: 'shell:1', tool: 'Bash', startedAt: 1, running, command: 'build', output: '' }],
  })

it.each(['turn', 'submission', 'subagent', 'shell', 'Monitor', '/loop', 'question'])(
  'deferred plugin launch waits for %s and retries on release without idle polling',
  async (work) => {
    const { session, hibernate, pluginWait } = await open()
    const { id } = session
    let release: () => void | Promise<void>
    switch (work) {
      case 'shell':
        await shell(session, true)
        release = () => shell(session, false)
        break
      case 'Monitor':
        pendingMcpCalls.set('monitor', { sessionId: id, toolName: 'Monitor' } as never)
        release = () => {
          pendingMcpCalls.delete('monitor')
          commandsChanged(id)
        }
        break
      case 'subagent':
        session.childSessions.push('child')
        sessions.set('child', { state: 'running' } as PtySession)
        release = () => {
          sessions.delete('child')
          sessionPolicyChanged(id)
        }
        break
      case '/loop': {
        const timer = { type: 'tool_use', name: 'ScheduleWakeup', input: { delaySeconds: 90 } }
        noteScheduledWakeups(session, [{ type: 'assistant', message: { content: [timer] } }])
        release = () => {
          vi.advanceTimersByTime(90_000 + SCHEDULED_WAKEUP_MARGIN_MS)
        }
        break
      }
      case 'question':
        session.pendingElicitations.set('q', {} as never)
        release = () => {
          session.pendingElicitations.clear()
          sessionPolicyChanged(id)
        }
        break
      default:
        vi.spyOn(session.agentInput!, 'liveWork').mockReturnValue(work === 'turn' ? 'turn' : 'submission')
        release = () => {
          vi.mocked(session.agentInput!.liveWork!).mockReturnValue(null)
          sessionPolicyChanged(id)
        }
    }
    publish()
    tick()
    vi.advanceTimersByTime(30_000)
    expect(hibernate).not.toHaveBeenCalled()
    expect(pluginWait.mock.calls).toEqual([[id, true]])
    await release()
    tick()
    expect(hibernate).toHaveBeenCalledTimes(1)
  },
)

it('coalesces changes during startup and cancels a reverted update while blocked', async () => {
  const first = await open('first', () => publish())
  expect(first.hibernate).toHaveBeenCalledOnce()
  const second = await open('second')
  second.session.pendingElicitations.set('q', {} as never)
  publish()
  tick()
  publish('old')
  tick()
  expect(second.pluginWait.mock.calls).toEqual([
    ['second', true],
    ['second', false],
  ])
  expect(second.hibernate).not.toHaveBeenCalled()
})

it('uses the idle deadline instead of restarting chats already due to sleep', async () => {
  vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '15')
  const chats = await Promise.all(Array.from({ length: 10 }, (_, i) => open(String(i))))
  for (const { session } of chats) session.lastActivityAt = new Date(Date.now() - 900_000)
  const live = await open('live', undefined, false)
  publish()
  tick()
  for (const chat of chats) expect(chat.hibernate).toHaveBeenCalledExactlyOnceWith('idle')
  expect(pluginsPending(live.session)).toBe(false)
  expect(live.hibernate).not.toHaveBeenCalled()
})

it('refreshes a ten-second-old chat but lets capacity pressure reclaim an older one', async () => {
  vi.stubEnv('BRIDGE_HIBERNATE_IDLE_MIN', '15')
  vi.stubEnv('BRIDGE_MAX_AWAKE_SESSIONS', '1')
  vi.stubEnv('BRIDGE_HIBERNATE_EVICT_IDLE_S', '60')
  const fresh = await open('fresh')
  const older = await open('older')
  // Only processes with a terminal count towards capacity.
  delete fresh.session.agentInput
  delete older.session.agentInput
  fresh.session.lastActivityAt = new Date(Date.now() - 10_500)
  older.session.lastActivityAt = new Date(Date.now() - 61_000)
  publish()
  tick()
  expect(fresh.hibernate).toHaveBeenCalledExactlyOnceWith('plugin-change')
  expect(older.hibernate).toHaveBeenCalledExactlyOnceWith('capacity')
})
