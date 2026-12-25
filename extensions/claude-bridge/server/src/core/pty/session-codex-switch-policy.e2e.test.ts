import { state, port, app, createChat, say } from './session-codex-fixture.test-support'
import { switchTo } from './session-switch-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('engine switch inside one chat', () => {
  it('registers the workspace policy before a tool call after reconnect, cold resume and both engine switches', async () => {
    const { getUserSyncDir, getProjectSyncDir } = await import('../sync/storage')
    const owner = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
    const project = getProjectSyncDir(owner, '/work/project')
    fs.mkdirSync(project, { recursive: true })
    const pluginFile = path.join(project, 'codex-tool-hooks.json')
    fs.writeFileSync(pluginFile, '[]')
    const directory = getUserSyncDir(owner)
    fs.mkdirSync(directory, { recursive: true })
    const settings = path.join(directory, 'settings.json')
    const old = fs.existsSync(settings) ? fs.readFileSync(settings) : null
    const handler = { type: 'command', command: 'reviewed-fixture' }
    fs.writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Read', hooks: [handler] }] } }))
    async function inspect(frame: Record<string, any>, engine: string) {
      expect(frame.engine).toBe(engine)
      const response = await app.request('/api/hooks/active/' + frame.sessionId, {
        headers: { authorization: 'Bearer tok-a' },
      })
      expect(response.status).toBe(200)
      expect((await response.json()).hooks).toContainEqual(
        expect.objectContaining({
          event: 'PreToolUse',
          matcher: 'Read',
          handler,
          effectiveHost: 'local',
          source: { kind: 'user', client: true },
        }),
      )
    }
    let client = await Client.open(port)
    try {
      const created = await createChat(client, { engine: 'codex' })
      await inspect(created, 'codex')
      await say(client, 'start sample', 'hook-reconnect')
      const { conversationId } = await client.next((f) => f.type === 'session:conversation-id')
      await client.entry((e) => text(e).startsWith('echo: start sample'))
      client.close()
      const resume = {
        type: 'session:resume',
        token: 'tok-a',
        engine: 'codex',
        conversationId,
        protocolVersion: 1,
        codexHookProtocol: 1,
        cwd: '/work/project',
      }
      client = await Client.open(port)
      fs.unlinkSync(pluginFile)
      client.send(resume)
      expect(await client.next((f) => f.type === 'session:error' || f.type === 'session:created')).toMatchObject({
        type: 'session:created',
        reattached: true,
        sessionId: created.sessionId,
      })
      client.close()
      client = await Client.open(port)
      fs.writeFileSync(pluginFile, '[]')
      client.send(resume)
      const live = await client.next((f) => f.type === 'session:created')
      expect(live).toMatchObject({ reattached: true, sessionId: created.sessionId })
      await inspect(live, 'codex')
      let older = await Client.open(port)
      try {
        older.send({ ...resume, codexHookProtocol: undefined, hookSyncFailed: true })
        expect(await older.next((f) => f.type === 'session:created')).toMatchObject({
          reattached: true,
          sessionId: created.sessionId,
        })
        expect(await older.next((f) => f.type === 'session:error')).toMatchObject({
          type: 'session:error',
          fatal: false,
          error: expect.stringContaining('retries automatically'),
        })
        older.close()
        older = await Client.open(port)
        fs.unlinkSync(pluginFile)
        older.send({ ...resume, codexHookProtocol: undefined })
        expect(await older.next((f) => f.type === 'session:error' || f.type === 'session:created')).toMatchObject({
          type: 'session:created',
          reattached: true,
          sessionId: created.sessionId,
        })
        fs.writeFileSync(pluginFile, '[]')
      } finally {
        older.close()
      }
      // The successful reattach above transferred ownership away from this socket.
      client.close()
      client = await Client.open(port)
      client.send(resume)
      await client.next((f) => f.type === 'session:created')
      client.send({ type: 'session:end' })
      await client.next((f) => f.type === 'session:exit')
      client.close()
      client = await Client.open(port)
      client.send(resume)
      const cold = await client.next((f) => f.type === 'session:created')
      expect(cold.sessionId).not.toBe(created.sessionId)
      await inspect(cold, 'codex')
      await inspect((await switchTo(client, 'claude', 'claude-sonnet-5-5')).restarted, 'claude')
      await inspect((await switchTo(client, 'codex', 'gpt-fake')).restarted, 'codex')
    } finally {
      client.send({ type: 'session:end' })
      client.close()
      fs.rmSync(pluginFile, { force: true })
      if (old) fs.writeFileSync(settings, old)
      else fs.rmSync(settings, { force: true })
    }
  }, 30_000)

  it('keeps instructions scoped to the active project on create, resume and engine switch', async () => {
    const { tokenHash } = await import('@kamin/bridge-host/sync-namespace')
    const { getUserSyncDir, getProjectSyncDir } = await import('../sync/storage')
    const owner = tokenHash('tok-a')
    const projectA = '/work/instructions-a'
    const projectB = '/work/instructions-b'
    const markers = [
      [getUserSyncDir(owner), 'CLAUDE.md', 'SHARED-INSTRUCTION'],
      [getProjectSyncDir(owner, projectA), 'AGENTS.md', 'PROJECT-ALPHA'],
      [getProjectSyncDir(owner, projectB), 'AGENTS.md', 'PROJECT-BETA'],
    ] as const
    const file = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const instructionsAfter = (offset: number, method: string) => {
      const rows = fs
        .readFileSync(file)
        .subarray(offset)
        .toString()
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      const matching = rows.filter((row) => row.method === method)
      expect(matching).toHaveLength(1)
      return matching[0].instructions as string
    }
    const offset = () => (fs.existsSync(file) ? fs.statSync(file).size : 0)
    const expectScope = (instructions: string, own: string, sibling: string) => {
      expect(instructions.split('SHARED-INSTRUCTION')).toHaveLength(2)
      expect(instructions.split(own)).toHaveLength(2)
      expect(instructions).not.toContain(sibling)
    }
    let a = await Client.open(port)
    const b = await Client.open(port)
    try {
      for (const [dir, name, value] of markers) {
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, name), value)
      }
      let start = offset()
      expect(await createChat(a, { engine: 'codex', cwd: projectA })).toMatchObject({ engine: 'codex' })
      expectScope(instructionsAfter(start, 'thread/start'), 'PROJECT-ALPHA', 'PROJECT-BETA')
      await say(a, 'hello', 'scope-first')
      await a.entry((e) => text(e).startsWith('echo: hello'))
      const { conversationId } = await a.next((f) => f.type === 'session:conversation-id')

      const created = await createChat(b, { engine: 'claude', cwd: projectB })
      expect(created).toMatchObject({ engine: 'claude' })
      expectScope(fs.readFileSync(path.join(created.settingsDir, 'CLAUDE.md'), 'utf8'), 'PROJECT-BETA', 'PROJECT-ALPHA')
      start = offset()
      expect((await switchTo(b, 'codex', 'gpt-fake')).restarted.engine).toBe('codex')
      expectScope(instructionsAfter(start, 'thread/start'), 'PROJECT-BETA', 'PROJECT-ALPHA')

      a.send({ type: 'session:end' })
      await a.next((f) => f.type === 'session:exit')
      a.close()
      a = await Client.open(port)
      start = offset()
      a.send({ type: 'session:resume', token: 'tok-a', protocolVersion: 1, cwd: projectA, conversationId })
      expect(await a.next((f) => f.type === 'session:created')).toMatchObject({ engine: 'codex' })
      expectScope(instructionsAfter(start, 'thread/resume'), 'PROJECT-ALPHA', 'PROJECT-BETA')
    } finally {
      for (const c of [a, b]) {
        c.send({ type: 'session:end' })
        c.close()
      }
      for (const [dir, name] of markers) fs.rmSync(path.join(dir, name), { force: true })
    }
  }, 40_000)
})
