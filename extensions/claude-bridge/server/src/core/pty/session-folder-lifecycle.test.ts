// Settings-folder lifecycle through the session core (audit B1, B4, B5), with a
// fake engine whose PTY exits only when told to.
import { core, h, launched, socket } from './fake-engine.test-support'
import { beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/** ms until a killed PTY reports its exit; null: never. */
let exitAfterMs: number | null = 0
/** Models whose start fails; a number fails that many times, then starts. */
const failing = new Map<string, number>()
const order: string[] = []

beforeEach(() => {
  exitAfterMs = 0
  failing.clear()
  order.length = 0
  h.start = (launch) => {
    const model = launch.config.model ?? ''
    const left = failing.get(model)
    if (left !== undefined && left !== 0) {
      failing.set(model, left - 1)
      // Like the Claude driver: a failed start removes only a folder it made.
      fs.mkdirSync(launch.settingsDir, { recursive: true })
      if (launch.ownsSettingsDir) launch.host.cleanupSessionDir(launch.settingsDir)
      throw new Error(`cannot start ${model}`)
    }
    fs.mkdirSync(launch.settingsDir, { recursive: true })
    const listeners: ((e: { exitCode: number }) => void)[] = []
    let exited = false
    const exit = () => {
      if (exited) return
      exited = true
      order.push(`exit:${launch.sessionId}`)
      for (const l of listeners) l({ exitCode: 0 })
      launch.host.finalizeExit(launch.sessionId, 0)
    }
    return launched(launch, {
      model: launch.config.model,
      segmentPump: {
        stop: () => order.push(`flush:${launch.sessionId}:${fs.existsSync(launch.settingsDir)}`),
      },
      pty: {
        pid: 0,
        kill: () => {
          if (exitAfterMs !== null) setTimeout(exit, exitAfterMs)
        },
        onExit: (l: (e: { exitCode: number }) => void) => {
          listeners.push(l)
          return { dispose: () => listeners.splice(listeners.indexOf(l), 1) }
        },
        write() {},
        resize() {},
      },
    })
  }
})

describe('shutdown (audit B1)', () => {
  it('copies the last lines after the CLI exited and keeps every settings folder, as a normal exit does', async () => {
    exitAfterMs = 50
    // What each engine keeps in its folder to resume: Antigravity's transcript
    // pointer, a Claude and a Codex chat's own files.
    const kept = ['.bridge-agy-transcript-agy-1.json', 'claude-settings.json', 'codex-thread.json']
    const live = []
    for (const name of kept) {
      const session = await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, cwd: '/w' })
      fs.writeFileSync(path.join(session.settingsDir, name), '{}')
      live.push({ session, name })
    }
    await core.shutdownAll()
    for (const { session } of live) expect(order).toContain(`flush:${session.id}:true`)
    for (const { session } of live)
      expect(order.indexOf(`exit:${session.id}`)).toBeLessThan(order.indexOf(`flush:${session.id}:true`))
    for (const { session, name } of live) expect(fs.existsSync(path.join(session.settingsDir, name))).toBe(true)
    expect(core.sessions.size).toBe(0)
  })

  it('is bounded when a CLI never reports its exit', async () => {
    exitAfterMs = null
    const session = await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never })
    const started = Date.now()
    await core.shutdownAll()
    expect(Date.now() - started).toBeLessThan(6_000)
    expect(fs.existsSync(session.settingsDir)).toBe(true)
  }, 10_000)

  it('still removes the folder a failed launch created itself', async () => {
    failing.set('broken', 1)
    await expect(
      core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, model: 'broken' }),
    ).rejects.toThrow('cannot start broken')
    const launch = h.launches.at(-1)!
    expect(launch.ownsSettingsDir).toBe(true)
    expect(fs.existsSync(launch.settingsDir)).toBe(false)
  })
})

describe('launch folder ownership (audit B4)', () => {
  it('gives the launch ownership only of a folder this attempt creates', async () => {
    await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, cwd: '/w' })
    expect(h.launches[0]!.ownsSettingsDir).toBe(true)
    const existing = path.join(h.root, 'segments', 'seg-1')
    fs.mkdirSync(existing, { recursive: true })
    await core.createSession(socket, 'alice', 'tid-a', {
      engine: 'fake' as never,
      segmentStart: { settingsDir: existing },
    })
    expect(h.launches[1]!.ownsSettingsDir).toBe(false)
  })
})

describe('settings restart (audit B5)', () => {
  it('keeps the chat on a CLI when the new start fails and the first restore attempt too', async () => {
    const session = await core.createSession(socket, 'alice', 'tid-a', { engine: 'fake' as never, model: 'good' })
    failing.set('bad', Infinity)
    failing.set('good', 1)
    const error = await core
      .restartWithSettings(session.id, { model: 'bad', effort: null }, socket, 'alice', 'tid-a')
      .catch((e: unknown) => e)
    const { RestartFailedError } = await import('./session-restart-error')
    expect(error).toBeInstanceOf(RestartFailedError)
    const restored = (error as InstanceType<typeof RestartFailedError>).restored
    expect(restored).not.toBeNull()
    expect(restored!.model).toBe('good')
    expect(core.sessions.get(restored!.id)).toBe(restored)
  })
})
