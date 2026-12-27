import { withoutBridgeContext } from '@kamin/bridge-submissions'
import { port, createChat, say, rpcCalls, after } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import { describe, expect, it, vi } from 'vitest'

describe('codex chat over the Bridge session WebSocket', () => {
  describe('chat commands do what they do in a Claude chat, through app-server', () => {
    it("runs the chat's UserPromptSubmit, PreCompact and PostCompact hooks from Bridge's own facts", async () => {
      const dispatcher = await import('../hooks/dispatcher')
      const { registerSessionHooks } = await import('../hooks/registry')
      const calls: Record<string, any>[] = []
      const answers: Record<string, Record<string, unknown>> = {}
      const spy = vi.spyOn(dispatcher, 'dispatchHook').mockImplementation(async (_session, _hook, payload) => {
        calls.push(payload)
        return {
          stdout: '',
          stderr: '',
          exitCode: 0,
          outcome: 'success' as const,
          durationMs: 1,
          ...answers[String(payload.hook_event_name)],
        }
      })
      const client = await Client.open(port)
      try {
        const created = await createChat(client, { engine: 'codex' })
        const registered = registerSessionHooks(
          created.sessionId,
          {
            UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'prompt-check' }] }],
            PreCompact: [{ hooks: [{ type: 'command', command: 'before' }] }],
            PostCompact: [{ hooks: [{ type: 'command', command: 'after' }] }],
          },
          { kind: 'user', client: true },
        )
        for (const hook of registered.values()) {
          hook.codexToolHook = true
          hook.bridgeHook = true
        }
        const turns = rpcCalls('turn/start').length
        answers.UserPromptSubmit = {
          stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: 'HOOK-CTX-7' } }),
        }
        await say(client, 'with hook context', 'h1')
        const echoed = await client.entry((e) => text(e).startsWith('echo:') && text(e).includes('with hook context'))
        // The model got the hook's context with the prompt.
        expect(text(echoed)).toContain('HOOK-CTX-7')
        // The fake app-server appends its model and effort after the actual input.
        const input = text(echoed).slice('echo: '.length, text(echoed).lastIndexOf(' [model='))
        expect(withoutBridgeContext(input)).toBe('with hook context')
        expect(calls[0]).toMatchObject({ hook_event_name: 'UserPromptSubmit', prompt: 'with hook context' })

        answers.UserPromptSubmit = { exitCode: 2, stderr: 'NO-SEND-3' }
        await say(client, 'blocked prompt', 'h2')
        await vi.waitFor(() => {
          const receipt = client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'h2')
          // It goes back to its sender, as from every other engine.
          expect(receipt).toMatchObject({ state: 'cancelled', rejected: true, text: 'blocked prompt' })
          expect(receipt!.warning).toBe('Not sent: a hook blocked it. NO-SEND-3')
        })
        expect(rpcCalls('turn/start')).toHaveLength(turns + 1)

        await say(client, '/compact', 'h3')
        await vi.waitFor(() =>
          expect(
            calls.filter((c) => c.hook_event_name !== 'UserPromptSubmit').map((c) => [c.hook_event_name, c.trigger]),
          ).toEqual([
            ['PreCompact', 'manual'],
            ['PostCompact', 'manual'],
          ]),
        )
      } finally {
        spy.mockRestore()
        client.send({ type: 'session:end' })
        client.close()
      }
    }, 30_000)

    it('/model names the model and switches the next turn as the model selector does, without a model turn', async () => {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      const turns = rpcCalls('turn/start').length
      const answer = async (text: string, id: string) => {
        await say(client, text, id)
        let reply = ''
        await vi.waitFor(() => {
          const receipt = client.frames.findLast((f) => f.type === 'session:submission' && f.id === id)
          expect(receipt).toMatchObject({ state: 'read', committed: true })
          reply = receipt!.localResponse
        })
        return reply
      }
      expect(await answer('/model', 'm-show')).toContain(
        'Model: gpt-fake. Send /model <id> to change it: gpt-fake, gpt-fake-mini',
      )
      expect(await answer('/model gpt-nope', 'm-bad')).toContain('gpt-nope is not a ChatGPT model of this server')
      const from = client.frames.length
      expect(await answer('/model gpt-fake-mini', 'm-set')).toBe('Model: gpt-fake-mini from the next turn.')
      expect(await client.next((f) => f.type === 'session:model-changed', 5_000, from)).toMatchObject({
        model: 'gpt-fake-mini',
        inPlace: true,
      })
      expect(rpcCalls('turn/start')).toHaveLength(turns)
      await say(client, 'after typed model', 'm-turn')
      await client.entry((e) => text(e).startsWith('echo: after typed model [model=gpt-fake-mini'))
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)

    const planCard = (client: Client, from: number) =>
      client.next((f) => f.type === 'elicitation:request' && f.toolName === 'ExitPlanMode', 15_000, from)

    it.each(['menu', '/plan'])(
      '%s opens a read-only plan and approval restores the policy for implementation',
      async (source) => {
        const client = await Client.open(port)
        const { sessionId } = await createChat(client, { engine: 'codex', workspacePermission: 'acceptEdits' })
        const from = client.frames.length
        if (source === 'menu') {
          client.send({ type: 'session:workspace-permission', sessionId, mode: 'readOnly' })
          client.send({ type: 'session:codex-collaboration', sessionId, mode: 'plan' })
        }
        await say(client, (source === '/plan' ? '/plan ' : '') + 'design PLAN-R1', 'a1')
        const card = await planCard(client, from)
        expect(card.message).toContain('1. design PLAN-R1')
        expect(rpcCalls('turn/start').at(-1)).toMatchObject({
          collaborationMode: { mode: 'plan' },
          sandboxPolicy: { type: 'readOnly' },
        })
        const mark = client.frames.length
        if (source === '/plan') client.send({ type: 'session:workspace-permission', sessionId, mode: 'readOnly' })
        client.send({
          type: 'elicitation:response',
          requestId: card.requestId,
          action: 'accept',
          content: { workspacePermission: 'acceptEdits' },
        })
        expect(
          await client.next(
            (f) => f.type === 'session:codex-collaboration' && f.codexCollaboration.selected === 'default',
            10_000,
            mark,
          ),
        ).toBeTruthy()
        await client.entry((e) => e.type === 'assistant' && text(e).startsWith('echo: Implement the plan.'), 15_000)
        expect(rpcCalls('turn/start').at(-1)).toMatchObject({
          collaborationMode: { mode: 'default' },
          sandboxPolicy: { type: 'externalSandbox' },
        })
        await client.next((f) => f.type === 'elicitation:resolved' && f.requestId === card.requestId, 10_000, mark)
        client.send({ type: 'session:end' })
        client.close()
      },
      30_000,
    )

    it('a mode picked while the plan waits approves it; a message sent instead withdraws the card', async () => {
      const client = await Client.open(port)
      const created = await createChat(client, { engine: 'codex' })
      let from = client.frames.length
      await say(client, '/plan first PLAN-S1', 's1')
      let card = await planCard(client, from)
      let mark = client.frames.length
      client.send({ type: 'session:codex-collaboration', sessionId: created.sessionId, mode: 'default' })
      await client.next((f) => f.type === 'elicitation:resolved' && f.requestId === card.requestId, 10_000, mark)
      await client.entry((e) => e.type === 'assistant' && text(e).startsWith('echo: Implement the plan.'), 15_000)
      expect(rpcCalls('turn/start').at(-1)!.collaborationMode).toMatchObject({ mode: 'default' })

      from = client.frames.length
      await say(client, '/plan second PLAN-S2', 's2')
      card = await planCard(client, from)
      mark = client.frames.length
      const turns = rpcCalls('turn/start').length
      await say(client, 'change step 1 instead', 's3')
      await client.next((f) => f.type === 'elicitation:resolved' && f.requestId === card.requestId, 10_000, mark)
      await client.entry(
        (e) => e.type === 'assistant' && text(e).startsWith('echo: change step 1 instead') && after(client, mark)(e),
        15_000,
      )
      // The answer went to the thread as a message, still in Plan; nothing was implemented.
      expect(rpcCalls('turn/start')).toHaveLength(turns + 1)
      expect(rpcCalls('turn/start').at(-1)!.collaborationMode).toMatchObject({ mode: 'plan' })
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)

    it('rejecting the plan stays in Plan mode and starts no turn', async () => {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      const from = client.frames.length
      await say(client, '/plan only PLAN-T1', 't1')
      const card = await planCard(client, from)
      const turns = rpcCalls('turn/start').length
      const mark = client.frames.length
      client.send({ type: 'elicitation:response', requestId: card.requestId, action: 'deny' })
      await client.next((f) => f.type === 'elicitation:resolved' && f.requestId === card.requestId, 10_000, mark)
      await new Promise((r) => setTimeout(r, 300))
      expect(rpcCalls('turn/start')).toHaveLength(turns)
      const { getSession } = await import('./session-core')
      const { codexBinding } = await import('./codex-bindings')
      const created = client.frames.find((f) => f.type === 'session:created')!
      expect(codexBinding(getSession(created.sessionId)!)!.agent.collaboration.selected).toBe('plan')
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)
  })
})
