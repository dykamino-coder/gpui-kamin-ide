import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { codexAuthIdentity, CodexRuntime } from './codex-runtime'
import { CodexHost } from './codex-host'
import { CODEX_HOME_LOCK_FILE } from './codex-home-lock'
import { FakeCodexProcess } from './fixtures/fake-process'

const signIn = (home: string, accountId: string) =>
  fs.writeFileSync(
    path.join(home, 'auth.json'),
    JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: accountId, access_token: 'fixture-secret' } }),
  )

function fakeRuntime(home: string, account: () => { type: string; email: string } | null) {
  const processes: FakeCodexProcess[] = []
  const runtime = new CodexRuntime({
    home,
    env: {},
    startHost: async () => {
      const proc = new FakeCodexProcess({ 'account/read': () => ({ account: account() }), 'account/logout': () => {} })
      processes.push(proc)
      return new CodexHost(proc)
    },
  })
  return { runtime, processes }
}

it('keeps the shared app-server and its chats running while a Codex terminal is open', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-terminal-'))
  signIn(home, 'account-a')
  const { runtime, processes } = fakeRuntime(home, () => ({ type: 'chatgpt', email: 'a@example.test' }))
  const changed = vi.fn()
  runtime.onAccountChange(changed)
  try {
    const host = await runtime.host()
    const detach = host.attach('chat-thread', { onNotification: () => {}, onExit: () => {} })
    const release = await runtime.acquireTerminal()
    // The console no longer stops the app-server or takes its lock.
    expect(processes[0]!.exited).toBeUndefined()
    expect(await runtime.host()).toBe(host)
    expect(fs.existsSync(path.join(home, CODEX_HOME_LOCK_FILE))).toBe(false)
    // Account writers of the app-server wait for the console.
    await expect(runtime.startDeviceLogin()).rejects.toThrow('Exit the Codex terminal')
    await expect(runtime.logout()).rejects.toThrow('Exit the Codex terminal')
    await release()
    await release()
    // Same account: the app-server stays.
    expect(processes).toHaveLength(1)
    expect(changed).toHaveBeenCalledOnce()
    detach()
    await runtime.logout()
  } finally {
    await runtime.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('replaces the app-server after a terminal sign-in change once no chat is on it', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-terminal-'))
  signIn(home, 'account-a')
  let email = 'a@example.test'
  const { runtime, processes } = fakeRuntime(home, () => ({ type: 'chatgpt', email }))
  const changed = vi.fn()
  runtime.onAccountChange(changed)
  try {
    const host = await runtime.host()
    const detach = host.attach('chat-thread', { onNotification: () => {}, onExit: () => {} })
    const release = await runtime.acquireTerminal()
    signIn(home, 'account-b')
    email = 'b@example.test'
    await release()
    // A chat is still on the old app-server: it is not interrupted.
    expect(processes).toHaveLength(1)
    expect(host.alive).toBe(true)
    detach()
    // The next use with no chat starts a new app-server on the new account.
    const next = await runtime.host()
    expect(next).not.toBe(host)
    expect(host.alive).toBe(false)
    expect(processes).toHaveLength(2)
    expect(await runtime.accountStatus({ fresh: true })).toMatchObject({ email: 'b@example.test' })
    expect(await runtime.host()).toBe(next)
  } finally {
    await runtime.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('replaces an idle app-server right after the terminal signs out', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-terminal-'))
  signIn(home, 'account-a')
  let account: { type: string; email: string } | null = { type: 'chatgpt', email: 'a@example.test' }
  const { runtime, processes } = fakeRuntime(home, () => account)
  const changed = vi.fn()
  runtime.onAccountChange(changed)
  try {
    await runtime.accountStatus()
    const release = await runtime.acquireTerminal()
    fs.rmSync(path.join(home, 'auth.json'))
    account = null
    await release()
    expect(processes).toHaveLength(2)
    expect(processes[0]!.exited).toBeDefined()
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ loggedIn: false }))
  } finally {
    await runtime.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('identifies the sign-in by mode and account id only', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-terminal-id-'))
  try {
    expect(codexAuthIdentity(home)).toBe('signed-out')
    signIn(home, 'account-a')
    const a = codexAuthIdentity(home)
    expect(a).not.toContain('fixture-secret')
    fs.writeFileSync(
      path.join(home, 'auth.json'),
      JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'account-a', access_token: 'refreshed' } }),
    )
    expect(codexAuthIdentity(home)).toBe(a)
    signIn(home, 'account-b')
    expect(codexAuthIdentity(home)).not.toBe(a)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('prepares the runtime home before the first CLI and honors its container environment', async () => {
  const operator = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-terminal-env-'))
  const home = path.join(operator, '.codex')
  const homeProbe = vi.spyOn(os, 'homedir').mockReturnValue(operator)
  const startHost = vi.fn(
    async () => new CodexHost(new FakeCodexProcess({ 'account/read': () => ({ account: null }) })),
  )
  const runtime = new CodexRuntime({ home, env: { BRIDGE_CONTAINER: '1', BRIDGE_CODEX_HOME: home }, startHost })
  try {
    const release = await runtime.acquireTerminal()
    expect(startHost).toHaveBeenCalledOnce()
    expect(startHost).toHaveBeenCalledWith(home)
    await release()
    expect(startHost).toHaveBeenCalledOnce()
  } finally {
    await runtime.close()
    homeProbe.mockRestore()
    fs.rmSync(operator, { recursive: true, force: true })
  }
})
