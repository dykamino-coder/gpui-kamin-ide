import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { Client } from '../../../test-support/session-client'
import { createChat, port, state } from './session-codex-fixture.test-support'

vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(state.home, 'console-only-home'))
vi.mock('../engine/engine-enablement', async (original) => ({
  ...(await original<typeof import('../engine/engine-enablement')>()),
  engineEnabled: () => true,
}))
afterAll(() => vi.unstubAllEnvs())

it('updates both open chats after console status, dashboard refresh and logout', async () => {
  const home = await import('./antigravity-home')
  const { agyAccountCommand } = await import('../engine/antigravity-admin-command')
  home.observeAntigravitySignIn(false)
  const clients = await Promise.all([Client.open(port), Client.open(port)])
  const preferences = async (client: Client, from: number, expected: boolean) => {
    const frame = await client.next((f) => f.type === 'agent:preferences', 3000, from)
    expect(frame.auth.antigravity.loggedIn).toBe(expected)
    if (expected) expect(frame.auth.antigravity.reason).toBeNull()
  }
  for (const client of clients) {
    expect(await createChat(client, { engine: 'codex' })).toMatchObject({ engine: 'codex' })
    await preferences(client, 0, false)
  }

  // Feed the same split output as a console PTY without invoking a real account command.
  for (const action of ['status', 'logout'] as const) {
    const from = clients.map((client) => client.frames.length)
    const { observe } = await agyAccountCommand('agy', action)()
    if (action === 'status') {
      observe!.output('Signed in a')
      observe!.output('s test@example.invalid (Google OAuth).\r\n')
    }
    observe!.exit(0)
    const loggedIn = action === 'status'
    expect(home.antigravityAccount(true).loggedIn).toBe(loggedIn)
    await Promise.all(clients.map((client, i) => preferences(client, from[i]!, loggedIn)))
  }
}, 15000)
