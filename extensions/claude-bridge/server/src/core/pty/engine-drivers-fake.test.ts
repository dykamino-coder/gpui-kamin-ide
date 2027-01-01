import { core, h, launched, socket } from './fake-engine.test-support'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// A third engine "fake", known only to the registry and the engine id reader
// (mocks), is created, registered (with its engine named by the core) and
// stopped through the session core; it declares no native resume, so a
// resume is refused before its driver is called. Other paths (switch,
// restart, hibernation, WS handling) are not exercised here.
const killed: string[] = []
beforeEach(() => {
  killed.length = 0
  h.start = (launch) =>
    launched(launch, {
      bearerHash: launch.config.bearerHash,
      pty: {
        pid: 0,
        kill: () => {
          killed.push(launch.sessionId)
          queueMicrotask(() => launch.host.finalizeExit(launch.sessionId, 0))
        },
        onExit: () => ({ dispose() {} }),
        write() {},
        resize() {},
      },
    })
})

describe('a third engine through the driver registry', () => {
  it('starts Antigravity disabled until an administrator enables it, before spawning its CLI', async () => {
    await expect(core.createSession(socket, 'alice', 'tid-a', { engine: 'antigravity' })).rejects.toThrow(
      'disabled by the administrator',
    )
    expect(core.sessions.size).toBe(0)
  })

  it('refuses a disabled engine before calling its driver', async () => {
    const enablement = await import('../engine/engine-enablement')
    const enabled = vi.spyOn(enablement, 'engineEnabled').mockReturnValueOnce(false)
    try {
      await expect(
        core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, cwd: '/work' }),
      ).rejects.toThrow('disabled by the administrator')
      expect(h.launches).toHaveLength(0)
      expect(core.sessions.size).toBe(0)
    } finally {
      enabled.mockRestore()
    }
  })

  it('is created, registered and stopped through the core', async () => {
    const session = await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, cwd: '/work' })
    expect(h.launches).toHaveLength(1)
    const launch = h.launches[0]!
    expect(launch.config.resumeConversationId).toBeUndefined()
    expect(launch.settingsDir.startsWith(path.join(h.root, 'sessions', 'tid-a-'))).toBe(true)
    expect(launch.settingsDirSource).toBe('fresh')
    expect(core.sessions.get(session.id)).toBe(session)
    expect(session.engine).toBe('fake')
    expect(core.countUserSessions('tid-a')).toBe(1)
    core.destroySession(session.id, 'explicit_end')
    expect(killed).toEqual([session.id])
    await new Promise((r) => setTimeout(r, 0))
    expect(core.sessions.has(session.id)).toBe(false)
  })

  it('refuses a resume before calling the driver', async () => {
    const settingsDir = path.join(h.root, 'sessions', 'tid-a', 'chat')
    fs.mkdirSync(settingsDir, { recursive: true })
    await expect(
      core.createSession(socket, 'alice', 'tid-a', {
        engine: 'fake' as never,
        reuseSettingsDir: settingsDir,
        resumeConversationId: '0b6f3f3e-1c1a-4c55-9e1b-7a1d2c3b4a59',
      }),
    ).rejects.toThrow('The fake engine cannot resume a conversation')
    expect(h.launches).toHaveLength(0)
    expect(core.sessions.size).toBe(0)
  })

  it('keeps an unsupported native session alive when a restart is requested', async () => {
    const session = await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never })
    session.cliConversationId = '0b6f3f3e-1c1a-4c55-9e1b-7a1d2c3b4a59'
    session.conversation = { id: session.cliConversationId, dir: session.settingsDir }
    await expect(
      core.restartWithSettings(session.id, { model: 'another-model', effort: null }, socket, 'alice', 'tid-a'),
    ).rejects.toThrow('cannot resume')
    await expect(
      core.restartWithSettings(session.id, { model: null, effort: 'high' }, socket, 'alice', 'tid-a'),
    ).rejects.toThrow('cannot resume')
    expect(killed).toHaveLength(0)
    expect(core.sessions.get(session.id)).toBe(session)
  })

  it('restarts a chat its engine never wrote afresh, on the same engine, with the new settings', async () => {
    const session = await core.createSession(socket, 'alice', 'tid-a', {
      engine: 'fake' as never,
      cwd: '/work',
      basePrompt: 'Standing rules',
      bearerHash: 'bearer-hash',
    })
    // Named by the CLI's start, before any turn wrote the conversation.
    session.cliConversationId = '0b6f3f3e-1c1a-4c55-9e1b-7a1d2c3b4a59'
    // The client registered its tools once, at create; the fresh start keeps them.
    const tool = { name: 'ClientLookup', description: 'Client lookup', inputSchema: { type: 'object' as const } }
    session.registeredTools.push(tool)
    const next = await core.restartWithSettings(
      session.id,
      { model: 'another-model', effort: 'low' },
      socket,
      'alice',
      'tid-a',
    )
    expect(killed).toEqual([session.id])
    expect(next.engine).toBe('fake')
    expect(h.launches[1]!.config).toMatchObject({ engine: 'fake', model: 'another-model', effort: 'low', cwd: '/work' })
    expect(h.launches[1]!.config.resumeConversationId).toBeUndefined()
    expect(h.launches[1]!.config).toMatchObject({ basePrompt: 'Standing rules', bearerHash: 'bearer-hash' })
    expect(next.registeredTools).toEqual([tool])
    expect(h.launches[1]!.config.carryRegistrations).toBeUndefined()
  })
})
