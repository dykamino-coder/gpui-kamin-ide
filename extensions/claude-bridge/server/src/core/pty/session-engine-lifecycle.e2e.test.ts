// Observe production drivers at their host boundary. Only the three CLI processes are simulated.
import { chat, connect, ENGINES, PAIRS, switchTo, teach, type Engine } from './session-three-engines.test-support'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Client } from '../../../test-support/session-client'
import { endTestSessions } from '../../../test-support/end-sessions'
import { eventBus } from '../events/bus'
import type { PtySession } from '../types/pty'
import { codexBinding } from './codex-bindings'
import { engineDriver } from './engine-drivers'
import { createSession } from './session-create'
import { ConversationAlreadyOwnedError, pendingHandover } from './session-conversation-owner'
import { SessionAdmission } from './session-admission'
import { countUserSessions, findSessionByConversation, sessions } from './session-registry'

const events: string[] = []
const opened = new Map<string, PtySession>()
const published = new Map<string, unknown>()
const unsubscribe: (() => void)[] = []
let delayExit = false
const delayed: (() => void)[] = []

// Delay the driver's exit listeners, not the process itself. The stop waiter
// installed later must still see the real exit and complete the handover.
function holdExit(session: PtySession) {
  const { pty } = session
  const subscribe = pty.onExit.bind(pty)
  const original = Object.getOwnPropertyDescriptor(pty, 'onExit')
  const onExit: typeof pty.onExit = (listener) => subscribe((event) => delayed.push(() => listener(event)))
  Object.defineProperty(pty, 'onExit', { configurable: true, value: onExit })
  return () => {
    if (original) Object.defineProperty(pty, 'onExit', original)
    else Reflect.deleteProperty(pty, 'onExit')
  }
}

let beforeRegister: (() => void) | undefined
let afterPublish: (() => void) | undefined

beforeEach(() => {
  for (const engine of ENGINES) {
    const driver = engineDriver(engine)
    const launch = driver.launch.bind(driver)
    vi.spyOn(driver, 'launch').mockImplementation((options) => {
      let restore: (() => void) | undefined
      const { register, finalizeExit } = options.host
      options.host.register = (session) => {
        const { id } = session
        const binding = codexBinding(session)
        if (binding) {
          const dispose = binding.dispose.bind(binding)
          vi.spyOn(binding, 'dispose').mockImplementation(() => {
            events.push('dispose ' + id)
            dispose()
          })
        }
        session.pty.onExit(() => events.push('exit ' + id))
        beforeRegister?.()
        register(session)
        expect(sessions.get(id)).toBe(session)
        expect(session.engine).toBe(engine)
        if (delayExit) restore = holdExit(session)
        opened.set(id, session)
        events.push('register ' + id)
      }
      options.host.finalizeExit = (id, code) => {
        events.push('finalize ' + id)
        finalizeExit(id, code)
      }
      return launch(options).finally(() => restore?.())
    })
  }
  unsubscribe.push(
    eventBus.on('session:created', ({ data }) => {
      const { sessionId } = data as { sessionId: string }
      published.set(sessionId, data)
      events.push('created ' + sessionId)
      afterPublish?.()
    }),
    eventBus.on('session:destroyed', ({ data }) => {
      const { sessionId } = data as { sessionId: string }
      events.push((sessions.has(sessionId) ? 'still registered ' : 'destroyed ') + sessionId)
    }),
  )
})

afterEach(async () => {
  delayExit = false
  for (const notify of delayed.splice(0)) notify()
  beforeRegister = afterPublish = undefined
  await endTestSessions()
  await Client.closeAll()
  for (const off of unsubscribe.splice(0)) off()
  vi.restoreAllMocks()
  opened.clear()
  published.clear()
  events.length = 0
})

function creation(id: string, engine: Engine) {
  const session = opened.get(id)!
  expect(session.engine).toBe(engine)
  expect(published.get(id)).toStrictEqual({
    sessionId: id,
    ...(engine === 'codex' ? { engine } : {}),
    tokenId: 'tid-a',
    userName: 'alice',
    cwd: '/work/project',
    state: 'running',
    createdAt: session.createdAt.toISOString(),
    lastActivityAt: expect.any(String),
    mcpCallCount: 0,
    inputCount: 0,
  })
  return ['register ' + id, 'created ' + id]
}

function retirement(id: string, engine: Engine) {
  return ['exit ' + id, ...(engine === 'codex' ? ['dispose ' + id] : [])]
}

function lifetime(id: string, engine: Engine) {
  return [...creation(id, engine), ...retirement(id, engine), 'finalize ' + id, 'destroyed ' + id]
}

it.each(ENGINES)(
  '%s publishes and retires once on creation and native resume',
  async (engine) => {
    const client = await chat(engine)
    const [id] = opened.keys()
    await teach(client, engine, 'LIFECYCLE')
    const { conversationId } = await client.next((frame) => frame.type === 'session:conversation-id')
    await endTestSessions()
    client.close()
    expect(events).toEqual(lifetime(id!, engine))
    const resumed = await connect()
    resumed.send({
      type: 'session:resume',
      token: 'tok-a',
      protocolVersion: 1,
      cwd: '/work/project',
      conversationId,
      noSpawnOnNotFound: true,
    })
    const next = await resumed.next((frame) => ['session:created', 'session:error'].includes(frame.type))
    expect(next).toMatchObject({ type: 'session:created', engine })
    expect(next.sessionId).not.toEqual(id)
    await endTestSessions()
    expect(events).toEqual([...lifetime(id!, engine), ...lifetime(next.sessionId, engine)])
    expect(sessions.size).toBe(0)
  },
  60000,
)

it.each(PAIRS)(
  '%s retires without closing the chat now owned by %s',
  async (from, to) => {
    const client = await chat(from)
    const [old] = opened.values()
    const id = old!.id
    const alias = 'earlier-' + id
    old!.conversationAliases = [alias]
    let liveAtExit = -1
    let protectedAtExit = false
    let competing: Promise<unknown> | undefined
    old!.pty.onExit(() => {
      liveAtExit = countUserSessions('tid-a')
      protectedAtExit = !!pendingHandover('tid-a', [alias]) && !findSessionByConversation('tid-a', alias)
      competing = createSession(client.ws, 'alice', 'tid-a', { resumeConversationId: alias }).catch((error) => error)
    })
    const next = await switchTo(client, to)
    expect(protectedAtExit).toBe(true)
    const conflict = await competing
    expect(conflict).toBeInstanceOf(ConversationAlreadyOwnedError)
    expect((conflict as ConversationAlreadyOwnedError).session).toBe(sessions.get(next))
    expect(findSessionByConversation('tid-a', alias)).toBe(sessions.get(next))
    expect(old!.isRestarting).toBe(true)
    // Eight other chats plus this one. A tenth chat must fit during the handoff.
    const admission = new SessionAdmission(
      () => sessions.size,
      () => liveAtExit + 8,
      200,
    )
    const release = admission.reserve('tid-a')
    expect(() => admission.reserve('tid-a')).toThrow('Max sessions reached')
    release()
    expect(old!.state).toBe('exited')
    expect([...sessions.keys()]).toEqual([next])
    const handoff = [...creation(id, from), ...creation(next, to), ...retirement(id, from)]
    expect(events).toEqual(handoff)
    expect(client.frames.filter((f) => ['session:closed', 'session:exit'].includes(f.type))).toEqual([])
    await endTestSessions()
    expect(events).toEqual([...handoff, ...retirement(next, to), 'finalize ' + next, 'destroyed ' + next])
  },
  60000,
)

it.each(ENGINES)(
  '%s reports a late exit after handover',
  async (engine) => {
    delayExit = true
    const client = await chat(engine)
    delayExit = false
    const [id] = opened.keys()
    const target = engine === 'claude' ? 'antigravity' : 'claude'
    const next = await switchTo(client, target)
    expect(delayed.length).toBeGreaterThan(0)
    expect(events).toEqual([...creation(id!, engine), ...creation(next, target), 'exit ' + id])
    for (const notify of delayed.splice(0)) notify()
    expect(events).toEqual([...creation(id!, engine), ...creation(next, target), ...retirement(id!, engine)])
    expect([...sessions.keys()]).toEqual([next])
    await teach(client, target, 'AFTER-DELAY')
  },
  60000,
)

for (const stage of ['before registration', 'after publication']) {
  it.each(ENGINES)(
    '%s cancels ' + stage,
    async (engine) => {
      const client = await connect()
      const controller = new AbortController()
      const cancel = () => controller.abort(new Error('cancel start'))
      if (stage === 'before registration') beforeRegister = cancel
      else afterPublish = cancel
      await expect(
        createSession(client.ws, 'alice', 'tid-a', { engine, cwd: '/work/project' }, controller.signal),
      ).rejects.toThrow('cancel start')
      await expect.poll(() => sessions.size, { timeout: 15000 }).toBe(0)
      if (stage === 'before registration') {
        // The virtual terminal is never published or killed. Its startup catch owns the binding.
        await expect
          .poll(() => events, { timeout: 15000 })
          .toEqual([expect.stringMatching(engine === 'codex' ? /^dispose / : /^exit /)])
      } else {
        const [id] = opened.keys()
        expect(events).toEqual(lifetime(id!, engine))
      }
    },
    30000,
  )
}
