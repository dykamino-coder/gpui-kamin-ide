import { expect, it, vi } from 'vitest'
import { registerMcpIPC, type McpIpcContext } from '../ipc/mcp'

const { handlers, entered, release } = vi.hoisted(() => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
  }
  return {
    handlers: new Map<string, (_event: object, id: string) => Promise<{ ok: boolean }>>(),
    entered: deferred<AbortSignal>(),
    release: deferred<void>(),
  }
})
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: never) => handlers.set(name, handler) },
}))
vi.mock('./oauth-store', () => ({ registrationFor: vi.fn() }))
vi.mock('./oauth-flow', () => ({
  oauthRequest: vi.fn(),
  registerOAuthClient: vi.fn(),
  discoverAuthorizationServerMetadata: async () => ({}),
  authorize: async ({ signal }: { signal: AbortSignal }) => {
    entered.resolve(signal)
    await release.promise
    return {}
  },
}))

it('disconnect during sign-in discards the delayed result and keeps the connector off', async () => {
  const manager = {
    getServers: () => [{ id: 's', url: 'https://example.invalid/mcp', oauth: { clientId: 'fixture', authServerUrl: 'https://example.invalid' } }],
    clearOAuthTokens: vi.fn(), saveOAuthTokens: vi.fn(), toggleServer: vi.fn(),
  }
  registerMcpIPC({ getMcpServerManager: () => manager } as unknown as McpIpcContext)
  const login = handlers.get('mcp:oauth-connect')!({}, 's')
  const signal = await Promise.race([entered.promise, login.then(value => { throw new Error(JSON.stringify(value)) })])
  await handlers.get('mcp:oauth-disconnect')!({}, 's')
  release.resolve()
  expect(await login).toMatchObject({ ok: false })
  expect(signal.aborted).toBe(true)
  expect(manager.saveOAuthTokens).not.toHaveBeenCalled()
  expect(manager.toggleServer).not.toHaveBeenCalled()
})
