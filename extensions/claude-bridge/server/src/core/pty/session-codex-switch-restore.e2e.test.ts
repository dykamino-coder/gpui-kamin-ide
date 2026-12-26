import { state, port, runtimeMod, app, newRuntime, createChat, say } from './session-codex-fixture.test-support'
import { switchTo } from './session-switch-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import { endTestSessions } from '../../../test-support/end-sessions'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('engine switch inside one chat', () => {
  it.each(['claude', 'codex'])(
    'scopes a cold resume effort to its %s engine hint',
    async (engine) => {
      const { getSession } = await import('./session-manager')
      const client = await Client.open(port)
      const first = await createChat(client, { engine: 'claude' })
      await say(client, '/fake-note resume-level', 'first')
      await client.entry((e) => e.type === 'assistant' && text(e).includes('noted: resume-level'))
      const conversationId = getSession(first.sessionId)!.cliConversationId
      expect(conversationId).toBeTruthy()
      client.send({ type: 'session:end' })
      await client.next((f) => f.type === 'session:exit')
      client.close()

      const again = await Client.open(port)
      again.send({ type: 'session:resume', token: 'tok-a', conversationId, engine, effort: 'low' })
      const resumed = await again.next((f) => f.type === 'session:created')
      expect(resumed.engine).toBe('claude')
      const config = getSession(resumed.sessionId)!.launchConfig
      expect(config?.engine).toBe('claude')
      const effort = config?.effort
      if (engine === 'claude') expect(effort).toBe('low')
      else expect(effort).not.toBe('low')
      again.send({ type: 'session:end' })
      again.close()
    },
    30_000,
  )

  it('changes an untouched Claude chat before its first turn and keeps the native identity', async () => {
    const { getSession } = await import('./session-manager')
    const { pristineClaudeChatId } = await import('./claude-permissions')
    const launched = vi.spyOn(await import('./session-plugin-args'), 'buildSessionClaudeArgs')
    const client = await Client.open(port)
    try {
      const created = await createChat(client, { engine: 'claude' })
      const session = getSession(created.sessionId)!
      // Same shape as Claude Code 2.1.328: authenticated startup has the native
      // identity, with no permission_mode until UserPromptSubmit or Stop.
      const startup = await client.next((f) => f.type === 'session:claude-permissions' && f.available?.includes('plan'))
      // The spawn arguments already establish the effective mode before that hook.
      expect(startup.selected).toBe('bypassPermissions')
      // Mode availability no longer implies that SessionStart has supplied the
      // native identity. Wait for its permission publication before restarting.
      await client.next((f) => f.type === 'session:claude-permissions' && !!pristineClaudeChatId(session))
      const id = pristineClaudeChatId(session)!
      expect(id).toBeTruthy()
      expect(session.cliConversationId).toBeNull()
      client.send({ type: 'session:change-claude-permission-mode', mode: 'plan', sessionId: session.id })
      const fresh = await client.next((f) => f.type === 'session:restarted', 15000)
      const args = launched.mock.results.at(-1)!.value
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan')
      expect(args[args.indexOf('--session-id') + 1]).toBe(id)
      expect(args).not.toContain('--resume')
      expect(getSession(fresh.sessionId)!.settingsDir).toBe(session.settingsDir)
    } finally {
      launched.mockRestore()
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 30000)

  it('resumes a native Claude PTY in the selected mode and retains it on cold restore', async () => {
    const { getSession } = await import('./session-manager')
    const { sessionCliControl } = await import('./session-cli-control')
    const { listSession } = await import('../hooks/registry')
    const launcher = await import('./session-plugin-args')
    const launched = vi.spyOn(launcher, 'buildSessionClaudeArgs')
    let client = await Client.open(port)
    try {
      const created = await createChat(client, { engine: 'claude' })
      expect(created.type).toBe('session:created')
      await say(client, '/fake-note permission-fixture', 'test-mode')
      const reply = await client.entry((e) => e.type === 'assistant' && text(e).includes('noted: permission-fixture'))
      const binding = getSession(created.sessionId)!
      const id = binding.cliConversationId!
      expect(id).toBeTruthy()
      // The fixture clock is fixed. Supply a current completed reply together
      // with the permission_mode and terminal OSC the fixture omits on
      // ordinary turns. Supply the documented signals; the actual PTY, WS, HTTP
      // authentication, transcript, resume orchestration and spawn args are real.
      fs.appendFileSync(
        binding.jsonlWatcher!.getFilePath()!,
        JSON.stringify({
          ...reply,
          uuid: reply.uuid + '-end',
          timestamp: new Date().toISOString(),
          message: { ...reply.message, stop_reason: 'end_turn' },
        }) + '\n',
      )
      const observe = async (session: typeof binding, mode: string) => {
        const stop = listSession(session.id).find((h) => h.source.kind === 'bridge' && h.event === 'Stop')!
        return app.request('/api/hooks/' + session.id + '/Stop/' + stop.id, {
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + session.mcpToken,
            'content-type': 'application/json',
            'X-Bridge-Hook-Relay': 'command',
          },
          body: JSON.stringify({ hook_event_name: 'Stop', permission_mode: mode, session_id: id, cwd: '/fixture' }),
        })
      }
      expect((await observe(binding, 'default')).status).toBe(200)
      sessionCliControl(binding)!.parser.feed('\x1b]7501;app=claude-code:state=idle\x07')
      const { permissionChangeBlocker } = await import('./claude-permissions')
      await vi.waitFor(() => expect(permissionChangeBlocker(binding)).toBeUndefined(), { timeout: 4000 })
      const cursor = client.frames.length
      client.send({ type: 'session:change-claude-permission-mode', sessionId: binding.id, mode: 'plan' })
      const fresh = await client.next((f) => f.type === 'session:restarted', 15000, cursor)
      expect(fresh.sessionId).not.toBe(binding.id)
      const args = launched.mock.results.at(-1)!.value
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan')
      expect(args[args.indexOf('--resume') + 1]).toBe(id)
      expect(args).not.toContain('--dangerously-skip-permissions')
      const requested = await client.next(
        (f) => f.type === 'session:claude-permissions' && f.sessionId === fresh.sessionId,
        10000,
        cursor,
      )
      expect(requested.requested).toBe('plan')
      expect(requested.selected).toBe('plan')
      expect((await observe(getSession(fresh.sessionId)!, 'plan')).status).toBe(200)
      await client.next((f) => f.type === 'session:claude-permissions' && f.selected === 'plan', 10000, cursor)
      client.send({ type: 'session:end' })
      await client.next((f) => f.type === 'session:exit', 10000, cursor)
      client.close()
      client = await Client.open(port)
      client.send({ type: 'session:resume', token: 'tok-a', conversationId: id, engine: 'claude' })
      const cold = await client.next((f) => f.type === 'session:created')
      const coldArgs = launched.mock.results.at(-1)!.value
      expect(coldArgs[coldArgs.indexOf('--permission-mode') + 1]).toBe('plan')
      expect(coldArgs[coldArgs.indexOf('--resume') + 1]).toBe(id)
      expect(coldArgs).not.toContain('--dangerously-skip-permissions')
      expect(getSession(cold.sessionId)!.launchConfig?.claudePermissionMode).toBe('plan')
      expect((await switchTo(client, 'codex', 'gpt-fake')).restarted.engine).toBe('codex')
      const back = (await switchTo(client, 'claude', 'claude-opus-5-5')).restarted
      expect(back.engine).toBe('claude')
      expect(getSession(back.sessionId)!.launchConfig?.claudePermissionMode).toBe('plan')
      const returnedArgs = launched.mock.results.at(-1)!.value
      expect(returnedArgs[returnedArgs.indexOf('--permission-mode') + 1]).toBe('plan')
      expect(returnedArgs).not.toContain('--dangerously-skip-permissions')
    } finally {
      launched.mockRestore()
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 30000)

  it('publishes the external catalog before Codex discovery on create, resume and engine switch', async () => {
    const file = path.join(state.home, 'first-tools.json')
    const capture = { FAKE_CODEX_CAPTURE_INITIAL_TOOLS: file }
    const previous = runtimeMod.codexRuntime()
    runtimeMod.setCodexRuntimeForTests(newRuntime(capture))
    let client = await Client.open(port)
    const externalTools = (name: string) => [{ name, description: 'Synthetic tool', inputSchema: { type: 'object' } }]
    const catalog = () => JSON.parse(fs.readFileSync(file, 'utf8')) as string[]
    try {
      expect(
        await createChat(client, { engine: 'codex', cwd: state.home, externalTools: externalTools('first_tool') }),
      ).toMatchObject({ type: 'session:created' })
      expect(catalog()).toContain('first_tool')
      await say(client, 'first turn', 'catalog-create')
      await client.entry((e) => text(e).startsWith('echo: first turn'))
      const conversationId = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
      client.send({ type: 'session:end' })
      await client.next((f) => f.type === 'session:exit')
      client.close()
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime(capture))
      client = await Client.open(port)
      client.send({
        type: 'session:resume',
        token: 'tok-a',
        conversationId,
        cwd: state.home,
        protocolVersion: 1,
        externalTools: externalTools('resumed_tool'),
      })
      await client.next((f) => f.type === 'session:created')
      expect(catalog()).toContain('resumed_tool')
      expect(catalog()).not.toContain('first_tool')
      expect((await switchTo(client, 'claude', 'claude-sonnet-5-5')).restarted.engine).toBe('claude')
      fs.unlinkSync(file)
      expect((await switchTo(client, 'codex', 'gpt-fake')).restarted.engine).toBe('codex')
      expect(catalog()).toContain('resumed_tool')
    } finally {
      client.send({ type: 'session:end' })
      client.close()
      await endTestSessions()
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(previous)
    }
  }, 240_000)
})
