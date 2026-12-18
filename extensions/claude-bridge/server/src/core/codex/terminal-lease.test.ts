import { testDirectorySync } from '../../../test-support/test-directory.mts'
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
    authWatchMs: 20,
    retireGraceMs: 0,
  })
  return { runtime, processes }
}

it('keeps the shared app-server and its chats running while a Codex terminal is open', async () => {
  const home = testDirectorySync(path.join(os.tmpdir(), 'bridge-terminal-'))
  signIn(home, 'account-a')
  const { runtime, processes } = fakeRuntime(home, () => ({ type: 'chatgpt', email: 'a@example.test' }))
  const changed = vi.fn()
  runtime.onAccountChange(changed)
  try {
    const host = await runtime.host()
    const detach = host.attach('chat-thread', { onNotification: () => {}, onGap: () => {}, onExit: () => {} })
    const release = await runtime.acquireTerminal()
    // The console no longer stops the app-server or takes its lock.
    expect(processes[0]!.exited).toBeUndefined()
    expect(await runtime.host()).toBe(host)
    expect(fs.existsSync(path.join(home, CODEX_HOME_LOCK_FILE))).toBe(false)
    // Sign-in goes ahead (the console's own Login is this action); sign-out
    // waits for the console, which would write its tokens back.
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

it('moves new chats and the account to a new app-server as soon as the terminal changes the sign-in', async () => {
  const home = testDirectorySync(path.join(os.tmpdir(), 'bridge-terminal-'))
  signIn(home, 'account-a')
  let email = 'a@example.test'
  const { runtime, processes } = fakeRuntime(home, () => ({ type: 'chatgpt', email }))
  const changed = vi.fn()
  runtime.onAccountChange(changed)
  try {
    const host = await runtime.host()
    const detach = host.attach('chat-thread', { onNotification: () => {}, onGap: () => {}, onExit: () => {} })
    const release = await runtime.acquireTerminal()
    // The sign-in happens in the console some time after it opened.
    await new Promise((resolve) => setTimeout(resolve, 100))
    signIn(home, 'account-b')
    email = 'b@example.test'
    // Seen while the terminal is still open, not only on its exit.
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(expect.objectContaining({ email: 'b@example.test' })), {
      timeout: 5000,
    })
    const next = await runtime.host()
    expect(next).not.toBe(host)
    expect(processes).toHaveLength(2)
    // The running chat stays on its app-server and still owns its thread.
    expect(host.alive).toBe(true)
    expect(next.isAttached('chat-thread')).toBe(true)
    await release()
    expect(await runtime.host()).toBe(next)
    detach()
    await vi.waitFor(() => expect(host.alive).toBe(false))
  } finally {
    await runtime.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('replaces an idle app-server right after the terminal signs out', async () => {
  const home = testDirectorySync(path.join(os.tmpdir(), 'bridge-terminal-'))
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
    await vi.waitFor(() => expect(processes[0]!.exited).toBeDefined())
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ loggedIn: false }))
  } finally {
    await runtime.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('takes a half-written auth.json for no change, and tells a terminal logout from an account change', async () => {
  const home = testDirectorySync(path.join(os.tmpdir(), 'bridge-terminal-'))
  signIn(home, 'account-a')
  const { runtime, processes } = fakeRuntime(home, () => ({ type: 'chatgpt', email: 'a@example.test' }))
  try {
    const host = await runtime.host()
    const detach = host.attach('chat-thread', { onNotification: () => {}, onGap: () => {}, onExit: () => {} })
    const release = await runtime.acquireTerminal()
    await new Promise((resolve) => setTimeout(resolve, 100))
    // codex rewriting the file: read mid-write it is no JSON.
    fs.writeFileSync(path.join(home, 'auth.json'), '{"auth_mode":"chat')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(host.replaced).toBe(false)
    expect(await runtime.host()).toBe(host)
    expect(processes).toHaveLength(1)
    // The same account written whole: still no change.
    signIn(home, 'account-a')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(host.replaced).toBe(false)
    // logout in the terminal: the chat's app-server is replaced as signed out.
    fs.rmSync(path.join(home, 'auth.json'))
    await vi.waitFor(() => expect(host.replacedBecause).toBe('signed-out'), { timeout: 5000 })
    await release()
    detach()
  } finally {
    await runtime.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('sees a sign-in change written whole only after the terminal closed on a half-written auth.json', async () => {
  const home = testDirectorySync(path.join(os.tmpdir(), 'bridge-terminal-'))
  signIn(home, 'account-a')
  const { runtime } = fakeRuntime(home, () => ({ type: 'chatgpt', email: 'b@example.test' }))
  try {
    const host = await runtime.host()
    const release = await runtime.acquireTerminal()
    fs.writeFileSync(path.join(home, 'auth.json'), '{"auth_mode":"chat')
    await release()
    // Simulate a same-size rewrite missed by the first watchFile poll.
    fs.unwatchFile(path.join(home, 'auth.json'))
    signIn(home, 'account-b')
    await vi.waitFor(() => expect(host.replacedBecause).toBe('account-changed'), { timeout: 5000 })
  } finally {
    await runtime.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('takes no change from a terminal opened while auth.json was half-written', async () => {
  const home = testDirectorySync(path.join(os.tmpdir(), 'bridge-terminal-'))
  signIn(home, 'account-a')
  const { runtime, processes } = fakeRuntime(home, () => ({ type: 'chatgpt', email: 'a@example.test' }))
  try {
    const host = await runtime.host()
    fs.writeFileSync(path.join(home, 'auth.json'), '{"auth_mode":"chat')
    const release = await runtime.acquireTerminal()
    signIn(home, 'account-a')
    await new Promise((resolve) => setTimeout(resolve, 300))
    await release()
    expect(host.replaced).toBe(false)
    expect(processes).toHaveLength(1)
  } finally {
    await runtime.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('identifies the sign-in by mode and account id only', () => {
  const home = testDirectorySync(path.join(os.tmpdir(), 'bridge-terminal-id-'))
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
    // An API key: a new key is a new sign-in, and the key itself is not kept.
    const apiKey = (key: string) =>
      fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: key }))
    apiKey('sk-fixture-one')
    const one = codexAuthIdentity(home)
    expect(one).not.toContain('sk-fixture-one')
    apiKey('sk-fixture-two')
    expect(codexAuthIdentity(home)).not.toBe(one)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('prepares the runtime home before the first CLI and honors its container environment', async () => {
  const operator = testDirectorySync(path.join(os.tmpdir(), 'bridge-terminal-env-'))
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
