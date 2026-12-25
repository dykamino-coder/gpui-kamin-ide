import { describe, expect, it, vi } from 'vitest'
import { engineAccountAction, quickCommands, terminalEngines, terminalTitleBanner } from './quick-commands'
import { codexTerminalArgs } from '../../../../core/server/terminal-codex'
import { ADMIN_ENGINES } from '../../../../core/engine/engines'

const engines = ADMIN_ENGINES.map((engine) => ({
  ...engine,
  enabled: true,
  capabilities: engine.admin,
  cli: { available: true, version: 'fixture', reason: null },
  account: { loggedIn: false, error: null },
}))

describe('terminal engine actions', () => {
  it('composes equal-width block-letter rows for every registry CLI title and future titles', () => {
    const banners = [...engines.map((engine) => engine.console.title), 'Future CLI'].map(terminalTitleBanner)
    for (const banner of banners) {
      const rows = banner.split('\n')
      expect(rows).toHaveLength(6)
      expect(new Set(rows.map((row) => row.length)).size).toBe(1)
      expect(banner).toContain('██')
      expect(banner).not.toMatch(/[A-Z]/)
    }
    expect(new Set(banners).size).toBe(banners.length)
  })
  it('derives tabs, names, placeholders and supported commands from every enabled registry entry', () => {
    expect(terminalEngines(engines).map((engine) => engine.displayName)).toEqual(['Claude', 'ChatGPT', 'Antigravity'])
    expect(terminalEngines(engines.map((engine) => ({ ...engine, enabled: false })))).toEqual([])
    expect(
      terminalEngines(engines.map((engine) => ({ ...engine, cli: { ...engine.cli, available: false } }))),
    ).toHaveLength(3)
    for (const engine of engines) {
      expect(quickCommands(engine).slice(0, -1)).toEqual(engine.console.commands)
      expect(quickCommands(engine).at(-1)).toMatchObject({ exit: true })
      expect(engine.console.title).toMatch(/CLI$/)
      expect(quickCommands(engine).every((command) => command.icon)).toBe(true)
    }
    const future = {
      ...engines[2],
      displayName: 'Future engine',
      console: {
        title: 'Future CLI',
        commands: [{ label: 'Launch', icon: 'fa-solid fa-rocket', launch: 'interactive' }],
      },
    }
    expect(terminalEngines([future])[0].console.title).toBe('Future CLI')
    expect(quickCommands(future).slice(0, -1)).toEqual(future.console.commands)
    expect(quickCommands(engines[2]).map((command) => command.label)).toEqual([
      'Antigravity',
      'Resume',
      'Auth Status',
      'Usage',
      'Models',
      'Login',
      'Logout',
      'Exit',
    ])
    expect(
      quickCommands(engines[0])
        .filter((q) => 'launch' in q)
        .map((q) => q.launch),
    ).toEqual(['interactive', 'resume', 'status', 'usage', 'login', 'logout'])
  })

  it('starts Codex, resumes the last thread and reads status; never launches CLI login/logout writers', () => {
    const commands = quickCommands(engines[1])
    expect(commands.map((q) => q.label)).toEqual([
      'ChatGPT',
      'Resume',
      'Auth Status',
      'Usage',
      'Login',
      'Logout',
      'Exit',
    ])
    expect(commands.filter((q) => 'launch' in q).map((q) => codexTerminalArgs(q.launch))).toEqual([
      ['--no-daemon'],
      ['--no-daemon', 'resume', '--last'],
      ['login', 'status'],
      ['--no-daemon'],
    ])
    expect(commands.filter((q) => 'account' in q).map((q) => q.account)).toEqual(['login', 'logout'])
    expect(() => codexTerminalArgs('login')).toThrow('Unknown')
    expect(() => codexTerminalArgs('logout')).toThrow('Unknown')
  })

  it.each(['login', 'logout'] as const)(
    're-reads the shared app-server account after %s, including a failed action',
    async (action) => {
      const events: string[] = []
      const api = {
        startEngineLogin: vi.fn(async () => {
          events.push('login')
        }),
        logoutEngine: vi.fn(async () => {
          events.push('logout')
        }),
        getEngineAccount: vi.fn(async () => {
          events.push('read')
        }),
      }
      await engineAccountAction('fixture', action, api)
      expect(events).toEqual([action, 'read'])
      expect(api.getEngineAccount).toHaveBeenCalledWith('fixture', true)
      expect(action === 'login' ? api.startEngineLogin : api.logoutEngine).toHaveBeenCalledWith('fixture')
      api.startEngineLogin.mockRejectedValueOnce(new Error('busy'))
      await expect(engineAccountAction('fixture', 'login', api)).rejects.toThrow('busy')
      expect(api.getEngineAccount).toHaveBeenCalledTimes(2)
    },
  )
})
