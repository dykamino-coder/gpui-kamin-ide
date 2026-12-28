import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineDescriptor } from '../../engine/engine-descriptor'
import { ADMIN_ENGINES } from '../../engine/engines'
import { consoleShell, launchEngineCommand } from '../../engine/admin-commands'
import { registerEngineAccountRoutes } from './engine-account'

const codex = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('Fixture must never access Codex')
  }),
)
vi.mock('../../codex/codex-runtime', () => ({ codexRuntime: codex }))
afterEach(() => vi.clearAllMocks())

function fixture() {
  const launch = vi.fn(async () => ({ file: 'fixture-cli', args: ['start'] }))
  const status = { loggedIn: false, email: null, planType: null, accountType: null, pendingLogin: null, error: null }
  const login = {
    loginId: 'fixture',
    verificationUrl: 'https://example.invalid/device',
    userCode: 'TEST',
    startedAt: 1,
  }
  const accountDriver = {
    status: vi.fn(async () => status),
    login: vi.fn(async () => login),
    logout: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    limits: vi.fn(async () => null),
  }
  const engine = {
    ...ADMIN_ENGINES[0]!,
    id: 'fixture-device',
    admin: { ...ADMIN_ENGINES[0]!.admin, login: 'device-code' },
    console: { title: 'Fixture CLI', commands: [{ label: 'Launch', icon: 'fixture', launch: 'start' }] },
    terminal: { start: launch },
    accountDriver,
  } as unknown as EngineDescriptor
  const registry = [...ADMIN_ENGINES, engine]
  const app = new Hono()
  registerEngineAccountRoutes(app, registry)
  return { app, registry, accountDriver, launch, status, login }
}

describe('registered engine administration drivers', () => {
  it('routes launch, status, device login, logout, cancellation and limits to a new registry driver', async () => {
    const f = fixture()
    expect(await launchEngineCommand('fixture-device', 'start', f.registry)).toEqual({
      file: 'fixture-cli',
      args: ['start'],
    })
    expect(f.launch).toHaveBeenCalledOnce()
    for (const [command, method, response] of [
      ['status?force=true', 'GET', f.status],
      ['login', 'POST', f.login],
      ['logout', 'POST', { ok: true }],
      ['cancel', 'POST', { ok: true }],
      ['limits?force=true', 'GET', { limits: null }],
    ] as const) {
      const res = await f.app.request(`/api/engines/fixture-device/account/${command}`, { method })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual(response)
    }
    expect(f.accountDriver.status).toHaveBeenCalledExactlyOnceWith(true)
    expect(f.accountDriver.login).toHaveBeenCalledOnce()
    expect(f.accountDriver.logout).toHaveBeenCalledOnce()
    expect(f.accountDriver.cancel).toHaveBeenCalledOnce()
    expect(f.accountDriver.limits).toHaveBeenCalledExactlyOnceWith(true)
    expect(codex).not.toHaveBeenCalled()
  })

  it('rejects unknown, missing, inherited and cross-engine launch commands before executing a driver', async () => {
    const f = fixture()
    for (const [id, command] of [
      ['missing', 'start'],
      ['fixture-device', 'resume'],
      ['fixture-device', 'toString'],
      ['fixture-device', ''],
      ['', 'start'],
      ['antigravity', 'start'],
    ]) {
      await expect(launchEngineCommand(id!, command!, f.registry)).rejects.toThrow(/Unknown/)
    }
    expect(f.launch).not.toHaveBeenCalled()
    expect(codex).not.toHaveBeenCalled()
  })

  it('launches the console shell without an engine command; the console environment applies', async () => {
    const f = fixture()
    const shell = await launchEngineCommand('', 'shell', f.registry)
    expect(shell).toEqual(consoleShell())
    expect(shell.args.join(' ')).not.toMatch(/claude|codex|agy/)
    // No launch env: the route starts it with terminalEnv() (proxy, CA, engine homes).
    expect(shell.env).toBeUndefined()
    expect(f.launch).not.toHaveBeenCalled()
  })

  it('refuses unknown engine/account command pairs and device login for a terminal-only engine', async () => {
    const f = fixture()
    for (const path of ['missing/account/login', 'claude/account/login', 'fixture-device/account/unknown']) {
      const res = await f.app.request(`/api/engines/${path}`, { method: 'POST' })
      expect(res.status).toBe(404)
      expect(((await res.json()) as { error: string }).error).toMatch(/Unknown/)
    }
    expect(f.accountDriver.login).not.toHaveBeenCalled()
    expect(codex).not.toHaveBeenCalled()
  })

  it('denies per-user API tokens before any account driver action', async () => {
    const f = fixture()
    const app = new Hono()
    app.use('*', async (c, next) => {
      c.set('authKind' as never, 'api' as never)
      await next()
    })
    registerEngineAccountRoutes(app, f.registry)
    const response = await app.request('/api/engines/fixture-device/account/login', { method: 'POST' })
    expect(response.status).toBe(403)
    expect(f.accountDriver.login).not.toHaveBeenCalled()
  })
})
