import { port, runtimeMod, newRuntime, createChat, say, rpcCalls, after } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

describe('codex chat over the Bridge session WebSocket', () => {
  describe('chat commands do what they do in a Claude chat, through app-server', () => {
    it('/clear starts a new thread in the same chat; /resume lists and returns to the one left', async () => {
      const client = await Client.open(port)
      const created = await createChat(client, { engine: 'codex' })
      await say(client, 'remember CLEAR-A7', 'c1')
      await client.entry((e) => text(e).startsWith('echo: remember CLEAR-A7'), 15_000)
      const { getSession } = await import('./session-core')
      const { codexBinding } = await import('./codex-bindings')
      const session = getSession(created.sessionId)!
      const first = codexBinding(session)!.agent.conversationId()!
      const starts = rpcCalls('thread/start').length
      const turns = rpcCalls('turn/start').length

      let from = client.frames.length
      expect(await say(client, '/clear', 'c2')).toMatchObject({ state: 'read' })
      const second = codexBinding(session)!.agent.conversationId()!
      expect(second).not.toBe(first)
      expect(rpcCalls('thread/start')).toHaveLength(starts + 1)
      expect(rpcCalls('turn/start')).toHaveLength(turns)
      await client.next((f) => f.type === 'session:conversation-id' && f.conversationId === second, 10_000, from)
      await client.next((f) => f.type === 'jsonl:status' && f.compacted === true, 10_000, from)

      from = client.frames.length
      await say(client, '/fake-recall CLEAR-A7', 'c3')
      const forgotten = await client.entry((e) => e.type === 'assistant' && after(client, from)(e), 15_000)
      expect(text(forgotten)).toBe('recall: nothing about CLEAR-A7')
      expect(forgotten.sessionId).toBe(second)

      // Without an id: the chat's own saved conversations, newest first, no model turn.
      const listed = await say(client, '/resume', 'c4')
      await vi.waitFor(() =>
        expect(client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'c4')).toMatchObject({
          state: 'read',
          committed: true,
        }),
      )
      const panel = client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'c4')!.localResponse
      expect(listed.id).toBe('c4')
      expect(panel).toContain(`/resume ${first}`)
      expect(panel).toContain('remember CLEAR-A7')
      expect(panel).not.toContain(`/resume ${second}`)

      from = client.frames.length
      expect(await say(client, `/resume ${first}`, 'c5')).toMatchObject({ state: 'read' })
      expect(codexBinding(session)!.agent.conversationId()).toBe(first)
      expect(rpcCalls('thread/resume').at(-1)).toBeTruthy()
      await client.next((f) => f.type === 'session:conversation-id' && f.conversationId === first, 10_000, from)
      await say(client, '/fake-recall CLEAR-A7', 'c6')
      const recalled = await client.entry(
        (e) => e.type === 'assistant' && text(e).startsWith('recall: remember CLEAR-A7') && after(client, from)(e),
        15_000,
      )
      expect(recalled.sessionId).toBe(first)
      expect(rpcCalls('turn/start')).toHaveLength(turns + 2)

      // An id that is not one of this chat's conversations is refused, nothing changes.
      await say(client, '/resume 11111111-2222-4333-8444-555555555555', 'c7')
      await vi.waitFor(() =>
        expect(
          client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'c7')?.localResponse,
        ).toContain('not one of the conversations of this chat'),
      )
      expect(codexBinding(session)!.agent.conversationId()).toBe(first)
      client.send({ type: 'session:end' })
      client.close()
    }, 60_000)

    it('/plan switches the chat to Plan mode; with a request, sends it in Plan mode', async () => {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      const turns = rpcCalls('turn/start').length
      let from = client.frames.length
      expect(await say(client, '/plan', 'p1')).toMatchObject({ state: 'read' })
      expect(await client.next((f) => f.type === 'session:codex-collaboration', 10_000, from)).toMatchObject({
        codexCollaboration: { selected: 'plan' },
      })
      expect(rpcCalls('turn/start')).toHaveLength(turns)

      from = client.frames.length
      expect(await say(client, '/plan design PLAN-Q2', 'p2')).toMatchObject({ state: 'read' })
      const answer = await client.entry(
        (e) => e.type === 'assistant' && text(e).startsWith('echo: design PLAN-Q2') && after(client, from)(e),
        15_000,
      )
      expect(answer).toBeTruthy()
      expect(rpcCalls('turn/start').at(-1)!.collaborationMode).toMatchObject({ mode: 'plan' })
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)

    it('/branch continues on a fork with the same history; the original stays resumable', async () => {
      const client = await Client.open(port)
      const created = await createChat(client, { engine: 'codex' })
      await say(client, 'remember BRANCH-B4', 'b1')
      await client.entry((e) => text(e).startsWith('echo: remember BRANCH-B4'), 15_000)
      const { getSession } = await import('./session-core')
      const { codexBinding } = await import('./codex-bindings')
      const session = getSession(created.sessionId)!
      const original = codexBinding(session)!.agent.conversationId()!
      const turns = rpcCalls('turn/start').length
      const from = client.frames.length
      expect(await say(client, '/branch', 'b2')).toMatchObject({ state: 'read' })
      const fork = codexBinding(session)!.agent.conversationId()!
      expect(fork).not.toBe(original)
      expect(rpcCalls('thread/fork')).not.toHaveLength(0)
      expect(rpcCalls('turn/start')).toHaveLength(turns)
      await client.next((f) => f.type === 'session:conversation-id' && f.conversationId === fork, 10_000, from)
      // The view keeps the history: the branch transcript starts with it.
      const branched = fs.readFileSync(codexBinding(session)!.transcriptPath, 'utf8')
      expect(branched).toContain('remember BRANCH-B4')
      expect(branched).not.toContain(`"sessionId":"${original}"`)
      await say(client, '/fake-recall BRANCH-B4', 'b3')
      const recalled = await client.entry(
        (e) => e.type === 'assistant' && text(e).startsWith('recall: remember BRANCH-B4') && e.sessionId === fork,
        15_000,
      )
      expect(recalled).toBeTruthy()
      await say(client, '/resume', 'b4')
      await vi.waitFor(() =>
        expect(
          client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'b4')?.localResponse,
        ).toContain(`/resume ${original}`),
      )
      client.send({ type: 'session:end' })
      client.close()
    }, 60_000)

    it('/hooks lists the chat hooks; /goal, /memory and /plugin say why they are off, without a model turn', async () => {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      const turns = rpcCalls('turn/start').length
      const answers: Record<string, string> = {}
      for (const name of ['hooks', 'goal', 'memory', 'plugin']) {
        await say(client, `/${name}`, `x-${name}`)
        await vi.waitFor(() => {
          const receipt = client.frames.findLast((f) => f.type === 'session:submission' && f.id === `x-${name}`)
          expect(receipt).toMatchObject({ state: 'read', committed: true })
          answers[name] = receipt!.localResponse
        })
      }
      expect(answers.hooks).toContain('Customize → Hooks')
      expect(answers.goal).toContain('goals turned off')
      expect(answers.memory).toContain('memories turned off')
      expect(answers.plugin).toContain('Customize → Plugins')
      expect(rpcCalls('turn/start')).toHaveLength(turns)
      client.send({ type: 'session:end' })
      client.close()
    }, 30_000)

    it('/branch answers in place before the first turn and when codex refuses it, leaving the chat free', async () => {
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_FORK_FAIL: 'no rollout found for thread id x' }))
      const client = await Client.open(port)
      try {
        await createChat(client, { engine: 'codex' })
        const committed = async (id: string) => {
          let answer = ''
          await vi.waitFor(() => {
            const receipt = client.frames.findLast((f) => f.type === 'session:submission' && f.id === id)
            expect(receipt).toMatchObject({ state: 'read', committed: true })
            answer = receipt!.localResponse
          })
          return answer
        }
        const forks = rpcCalls('thread/fork').length
        await say(client, '/branch', 'b-empty')
        // codex has no saved thread to copy before its first turn.
        expect(await committed('b-empty')).toBe('This chat has no ChatGPT conversation yet: send a message first.')
        expect(rpcCalls('thread/fork')).toHaveLength(forks)
        await say(client, 'first message', 'b-turn')
        await client.entry((e) => text(e).startsWith('echo: first message'))
        await say(client, '/branch', 'b-refused')
        // codex refuses the copy: the failure is the command's answer.
        expect(await committed('b-refused')).toContain('no rollout found for thread id x')
      } finally {
        client.send({ type: 'session:end' })
        client.close()
        await runtimeMod.codexRuntime().close()
        runtimeMod.setCodexRuntimeForTests(newRuntime())
      }
    }, 30_000)
  })
})
