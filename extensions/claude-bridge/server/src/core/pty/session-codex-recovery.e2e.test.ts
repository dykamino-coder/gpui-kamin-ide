import { state, port, runtimeMod, newRuntime, createChat, say } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import { fakeCliStartGate } from '../../../test-support/fake-cli-start-gate'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Field lessons of the Codex agent driver (same app-server protocol), end to end.
describe('codex chat survives the app-server and reports a stalled turn', () => {
  const notice = (needle: string) => (e: Record<string, any>) =>
    e.type === 'system' && typeof e.content === 'string' && e.content.includes(needle)

  // Each case gets a fresh crash history; the storm case keeps the defaults.
  async function freshRuntime(policy?: import('../codex/codex-host').RestartPolicy) {
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime({}, { ...policy, now: () => 0 }))
  }
  beforeEach(() => freshRuntime({ stormCrashes: 10, maxCrashes: 10 }))

  it('keeps the app-server after a completed turn, and resumes the thread on a restarted one after a crash', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    const runtime = runtimeMod.codexRuntime()
    const host = await runtime.host()
    await say(client, 'first', 'c1')
    await client.entry((e) => text(e).startsWith('echo: first'))
    // A finished turn is not a finished process: nothing restarts.
    await client.output('turn completed')
    expect(await runtime.host()).toBe(host)
    expect(host.alive).toBe(true)

    await say(client, '/fake-crash', 'c2')
    await client.entry(notice('Restarting it and resuming this conversation'))
    await client.entry(notice('Resumed the conversation on a restarted ChatGPT app-server'))
    const restarted = await runtime.host()
    expect(restarted).not.toBe(host)
    expect(host.crashed).toBe(true)

    // Same Bridge session, same thread, new app-server.
    expect(await say(client, 'after crash', 'c3')).toMatchObject({ state: 'read' })
    await client.entry((e) => text(e).startsWith('echo: after crash'))
    expect(client.frames.some((f) => f.type === 'session:exit')).toBe(false)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('queues a message sent during the restart and delivers it to the resumed thread', async () => {
    const gate = await fakeCliStartGate()
    try {
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(
        newRuntime({ FAKE_CODEX_START_GATE: gate.port }, { stormCrashes: 10, now: () => 0 }),
      )
      const client = await Client.open(port)
      const creating = createChat(client, { engine: 'codex' })
      ;(await gate.next())()
      await creating
      await say(client, '/fake-crash', 'q1')
      await client.entry(notice('Restarting it and resuming this conversation'))
      const release = await gate.next()
      // Sent during the restart: waits for the resume instead of failing.
      const from = client.frames.length
      client.send({ type: 'session:submitText', data: 'queued', submissionId: 'q2' })
      await client.next((f) => f.type === 'session:submission' && f.id === 'q2' && f.state === 'queued', 10_000, from)
      release()
      await client.next((f) => f.type === 'session:submission' && f.id === 'q2' && f.state === 'read', 15_000)
      // Шлюз удерживает восстановление до подтверждения очереди сервером.
      const states = client.frames
        .slice(from)
        .filter((f) => f.type === 'session:submission' && f.id === 'q2')
        .map((f) => f.state)
      expect(states.at(-1)).toBe('read')
      expect(states.slice(0, -1).every((state) => state === 'queued')).toBe(true)
      await client.entry((e) => text(e).startsWith('echo: queued'))
      // Delivered once, to the resumed thread.
      expect(client.entries().filter((e) => text(e).startsWith('echo: queued'))).toHaveLength(1)
      client.send({ type: 'session:end' })
      client.close()
    } finally {
      await gate.close()
    }
  }, 30_000)

  it('reports a turn that goes silent and clears the report when it ends', async () => {
    // Управляем только часами stall detector; сеть и дочерний CLI работают реально.
    const stallMs = 123_456_789
    process.env.BRIDGE_CODEX_STALL_MS = String(stallMs)
    const pending = new Map<NodeJS.Timeout, () => void>()
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    const clock = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: () => void,
      ms: number,
      ...args: unknown[]
    ) => {
      if (ms !== stallMs) return realSetTimeout(fn, ms, ...args)
      const handle = {
        unref() {
          return this
        },
      } as NodeJS.Timeout
      pending.set(handle, fn)
      return handle
    }) as typeof setTimeout)
    const clear = vi.spyOn(globalThis, 'clearTimeout').mockImplementation((handle) => {
      if (!pending.delete(handle as NodeJS.Timeout)) realClearTimeout(handle)
    })
    try {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      await say(client, '/fake-hang', 'h1')
      await client.entry((e) => e.type === 'user' && text(e) === '/fake-hang')
      expect(pending.size).toBe(1)
      for (const [handle, expire] of pending) {
        pending.delete(handle)
        expire()
      }
      const stalled = await client.entry(notice('No response from ChatGPT'))
      expect(stalled.level).toBe('warning')
      client.send({ type: 'session:interrupt' })
      await client.entry((e) => e.type === 'system' && e.interruptedByUser === true)
      // A normal turn afterwards is not reported.
      const before = client.entries().filter(notice('No response from ChatGPT')).length
      const mark = client.frames.length
      await say(client, 'quick', 'h2')
      await client.entry((e) => text(e).startsWith('echo: quick'))
      await client.next(
        (f) => f.type === 'session:activity' && f.promptReady === true && f.isWorking === false,
        10_000,
        mark,
      )
      expect(pending.size).toBe(0)
      expect(client.entries().filter(notice('No response from ChatGPT')).length).toBe(before)
      client.send({ type: 'session:end' })
      client.close()
    } finally {
      clear.mockRestore()
      clock.mockRestore()
      delete process.env.BRIDGE_CODEX_STALL_MS
    }
  }, 30_000)

  it('stops restarting after a crash storm and ends the chat with the reason', async () => {
    await freshRuntime() // default policy: two crashes right after start = storm
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, '/fake-crash', 's1')
    await client.entry(notice('Resumed the conversation'))
    await say(client, '/fake-crash', 's2')
    const failed = await client.entry(notice('ChatGPT could not be restarted'))
    expect(failed.content).toContain('restarts are paused')
    expect(await client.next((f) => f.type === 'session:exit')).toBeTruthy()
    client.close()
  }, 30_000)

  it('refuses a second session on a thread that is already open', async () => {
    const a = await Client.open(port)
    await createChat(a, { engine: 'codex' })
    await say(a, 'owner', 'd1')
    await a.entry((e) => text(e).startsWith('echo: owner'))
    const conv = (await a.next((f) => f.type === 'session:conversation-id')).conversationId
    const runtime = runtimeMod.codexRuntime()
    const { CodexAgentSession } = await import('../codex/codex-session')
    await expect(
      CodexAgentSession.start({ host: await runtime.host(), cwd: state.home, resumeThreadId: conv }),
    ).rejects.toThrow('already open in another Bridge session')
    a.send({ type: 'session:end' })
    a.close()
  }, 30_000)
})
