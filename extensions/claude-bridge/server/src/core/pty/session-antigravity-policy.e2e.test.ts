import { Client, port, hookSettings, success, upload, chat } from './session-antigravity-fixture.test-support'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

describe('Antigravity chat over the Bridge session WebSocket', () => {
  it('accepts source edits and keeps both existing and new chats available with an unsupported HTTP hook', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('old-hook') })
    const own = await chat('/work/rev58-http')
    try {
      const hash = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
      const response = await fetch(`http://127.0.0.1:${port}/api/sync/${hash}/user`, {
        method: 'POST',
        headers: { authorization: 'Bearer tok-a', 'content-type': 'application/json' },
        body: JSON.stringify({
          skills: { 'http-safe/SKILL.md': 'SHARED_SKILL' },
          settings: JSON.stringify({
            hooks: { PreToolUse: [{ hooks: [{ type: 'http', url: 'https://example.invalid' }] }] },
          }),
        }),
      })
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body.configurationErrors).toBeUndefined()
      await own.client.next((f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('http handlers'))
      expect(own.client.ws.readyState).toBe(WebSocket.OPEN)
      const { getUserSyncDir } = await import('../sync/storage')
      expect(fs.readFileSync(path.join(getUserSyncDir(hash), 'skills/http-safe/SKILL.md'), 'utf8')).toBe('SHARED_SKILL')
      const fresh = await chat('/work/rev58-http')
      try {
        await fresh.client.next(
          (f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('http handlers'),
        )
        await fresh.send('hello')
        expect(fresh.client.frames.some((f) => f.type === 'session:error')).toBe(false)
      } finally {
        fresh.close()
      }
    } finally {
      own.close()
    }
  }, 90_000)

  it('rev58: refuses to launch after a failed host snapshot instead of using stale plugins', async () => {
    await upload('tok-a', 'user', {})
    const client = await Client.open(port)
    try {
      client.send({
        type: 'session:create',
        token: 'tok-a',
        protocolVersion: 1,
        codexHookProtocol: 1,
        hookSyncFailed: true,
        engine: 'antigravity',
        cwd: '/work/rev58-stale',
      })
      const frame = await client.next((f) => ['session:error', 'session:created'].includes(f.type))
      expect(frame).toMatchObject({
        type: 'session:error',
        fatal: false,
        configurationRejected: true,
        error: expect.stringMatching(/sync|snapshot/i),
      })
      expect(client.ws.readyState).toBe(WebSocket.OPEN)
    } finally {
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 90_000)

  it('rev58: leaves a waiting tool permission valid when only a skill changes', async () => {
    const settings = hookSettings('skill-allow')
    await upload('tok-a', 'user', { settings })
    const own = await chat('/work/rev58-skill')
    let release!: (value: Record<string, unknown>) => void
    own.client.hookResponse = () =>
      new Promise((resolve) => {
        release = resolve
      })
    try {
      const finish = await own.start('tool read')
      await expect.poll(() => own.client.hookCalls.length, { timeout: 20_000 }).toBe(1)
      await upload('tok-a', 'user', { settings, skills: { 'fresh/SKILL.md': 'NEW_SKILL' } })
      release(success({ hookSpecificOutput: { permissionDecision: 'allow' } }))
      await finish()
      expect(own.client.mcpCalls).toHaveLength(1)
      await expect.poll(() => own.loaded().skills.fresh, { timeout: 20_000 }).toBeTruthy()
    } finally {
      release?.(success({ hookSpecificOutput: { permissionDecision: 'allow' } }))
      own.close()
    }
  }, 90_000)

  it('rev59: isolates a colliding command and releases the accepted tool policy gate', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('old-policy') })
    const own = await chat('/work/rev59-immutable')
    let release!: (value: Record<string, unknown>) => void
    own.client.hookResponse = () =>
      new Promise((resolve) => {
        release = resolve
      })
    try {
      const finish = await own.start('tool read')
      await expect.poll(() => own.client.hookCalls.length, { timeout: 20_000 }).toBe(1)
      const accepted = { settings: hookSettings('accepted-A'), skills: { 'fresh/SKILL.md': 'ACCEPTED_A' } }
      await upload('tok-a', 'user', accepted)
      await upload('tok-a', 'user', { ...accepted, commands: { 'fresh.md': 'CONFLICT_B' } })
      release(success({ hookSpecificOutput: { permissionDecision: 'allow' } }))
      await finish()
      await expect.poll(() => own.loaded().skills.fresh, { timeout: 20_000 }).toBeTruthy()
      own.client.hookResponse = () => success({ hookSpecificOutput: { permissionDecision: 'allow' } })
      await own.send('tool read')
      expect(own.client.hookCalls.some((call) => call.command === 'accepted-A')).toBe(true)
      expect(own.client.mcpCalls).toHaveLength(1)
      expect(own.client.ws.readyState).toBe(WebSocket.OPEN)
    } finally {
      release?.(success({ hookSpecificOutput: { permissionDecision: 'allow' } }))
      own.close()
    }
  }, 90_000)

  it('rev58: withholds an in-flight result when a new post policy is awaiting reload', async () => {
    await upload('tok-a', 'user', {})
    const own = await chat('/work/rev58-post')
    let release!: () => void
    own.client.mcpResponse = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    try {
      const finish = await own.start('tool read')
      await expect.poll(() => own.client.mcpCalls.length, { timeout: 20_000 }).toBe(1)
      await upload('tok-a', 'user', {
        settings: JSON.stringify({
          hooks: {
            PostToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'new-post-policy' }] }],
          },
        }),
      })
      release()
      await finish()
      expect(JSON.stringify(own.client.frames)).toContain('result withheld')
    } finally {
      release?.()
      own.close()
    }
  }, 90_000)

  it('rev58: retries an identical upload after a transient generation publication failure', async () => {
    await upload('tok-a', 'user', { skills: { 'old/SKILL.md': 'OLD' } })
    const own = await chat('/work/rev58-retry')
    const rename = fs.renameSync
    let failed = false
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
      if (!failed && String(destination) === path.join(own.session.settingsDir, '.agents')) {
        failed = true
        throw new Error('TEST_TRANSIENT_PUBLICATION')
      }
      return rename(source, destination)
    })
    try {
      const next = { skills: { 'new/SKILL.md': 'NEW' } }
      await upload('tok-a', 'user', next)
      await own.client.next(
        (f) => f.type === 'session:error' && String(f.error ?? f.message).includes('TEST_TRANSIENT'),
      )
      spy.mockRestore()
      await upload('tok-a', 'user', next)
      await expect.poll(() => own.loaded().skills.new, { timeout: 20_000 }).toBeTruthy()
      await own.send('tool read')
      expect(own.client.mcpCalls).toHaveLength(1)
    } finally {
      spy.mockRestore()
      own.close()
    }
  }, 90_000)
})
