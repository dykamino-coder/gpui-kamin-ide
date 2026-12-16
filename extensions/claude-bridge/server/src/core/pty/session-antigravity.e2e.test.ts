import { withChat, storedRequests, receipt } from './session-antigravity-fixture.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Antigravity chat over the Bridge session WebSocket', () => {
  it('creates a chat, switches it to plan before the first message and runs the task read-only', async () => {
    const { getSession } = await import('./session-core')
    await withChat({ cwd: '/work/project', model: 'fake-google-model' }, async ({ client, sessionId }) => {
      const modes = await client.next((f) => f.type === 'session:claude-permissions' && f.available?.includes('plan'))
      expect(modes.available).toEqual(['default', 'acceptEdits', 'auto', 'plan'])

      // agy names the conversation at start but writes nothing until the first
      // turn: the mode change restarts the chat afresh, not on a missing conversation.
      await client.next((f) => f.type === 'session:conversation-id')
      // The user picks once the chat is idle: Bridge's own /mcp check at agy's
      // first prompt has ended.
      const { engineModeChangeBlocker } = await import('./permission-modes')
      await expect
        .poll(() => engineModeChangeBlocker(getSession(sessionId)!, 'plan'), { timeout: 20_000 })
        .toBeUndefined()
      const from = client.frames.length
      client.send({ type: 'session:change-claude-permission-mode', sessionId, mode: 'plan' })
      const restarted = await client.next((f) => f.type === 'session:restarted', 30_000, from)
      await client.next(
        (f) => f.type === 'session:claude-permissions' && f.sessionId === restarted.sessionId && f.selected === 'plan',
        20_000,
        from,
      )
      expect(client.frames.slice(from).some((f) => f.type === 'session:exit' || f.type === 'session:error')).toBe(false)
      const session = getSession(restarted.sessionId)!
      const argv = JSON.parse(fs.readFileSync(path.join(session.settingsDir, 'fake-args.json'), 'utf8')) as string[]
      expect(argv).toEqual(expect.arrayContaining(['--mode', 'plan']))
      expect(argv).not.toContain('--conversation')

      // The task: plan refuses the edit, the read reaches the client.
      const send = async (data: string, submissionId: string) => {
        const at = client.frames.length
        client.send({ type: 'session:submitText', data, submissionId })
        await client.next(receipt(submissionId), 20_000, at)
        const busy = await client.next((f) => f.type === 'session:activity' && f.isWorking === true, 20_000, at)
        await client.next(
          (f) => f.type === 'session:activity' && f.isWorking === false,
          20_000,
          client.frames.indexOf(busy) + 1,
        )
      }
      await send('tool write', 'sub-write')
      expect(client.mcpCalls.map((f) => f.toolName)).not.toContain('Write')
      await send('tool read', 'sub-read')
      await expect.poll(() => client.mcpCalls.map((f) => f.toolName), { timeout: 20_000 }).toContain('Read')
      expect(client.mcpCalls.map((f) => f.toolName)).not.toContain('Write')
      expect(client.frames.some((f) => f.type === 'session:exit')).toBe(false)
    })
  }, 90_000)

  it('queues a message sent during a turn with its receipt and delivers it at once after Stop', async () => {
    // agy 1.5.20 sends no Stop hook after Ctrl+C (live 02.12): only its line and the prompt.
    await withChat(
      { cwd: '/work/queue' },
      async ({ client, dir }) => {
        client.send({ type: 'session:submitText', data: 'slow', submissionId: 'q-slow' })
        await expect.poll(() => fs.existsSync(path.join(dir, 'fake-slow.running')), { timeout: 20_000 }).toBe(true)
        const at = client.frames.length
        client.send({ type: 'session:submitText', data: 'after stop', submissionId: 'q-next' })
        // E4: Bridge's own receipt names the message and says it waits for the turn.
        const queued = await client.next(receipt('q-next'), 20_000, at)
        expect(queued).toMatchObject({ state: 'queued', cancelable: true, text: 'after stop' })
        await new Promise((resolve) => setTimeout(resolve, 500))
        // Not typed into agy's own queue, where a Ctrl+C would leave it unsent.
        expect(fs.existsSync(path.join(dir, 'fake-native-queue.txt'))).toBe(false)
        const stopped = Date.now()
        client.send({ type: 'session:interrupt' })
        const read = await client.next(
          receipt('q-next', (f) => f.state === 'read'),
          20_000,
          at,
        )
        expect(read.uuid).toEqual(expect.any(String))
        expect(Date.now() - stopped).toBeLessThan(10_000)
        await client.next(
          (f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries ?? []).includes('Fake response: after stop'),
          20_000,
          at,
        )
        expect(fs.existsSync(path.join(dir, 'fake-returned-input.txt'))).toBe(false)
      },
      { FAKE_AGY_CANCEL: 'screen' },
    )
  }, 90_000)

  it('delivers a message and a command sent during a turn in the order they were sent, after Stop', async () => {
    await withChat(
      { cwd: '/work/order' },
      async ({ client, sessionId, dir }) => {
        client.send({ type: 'session:submitText', data: 'slow', submissionId: 'o-slow' })
        await expect.poll(() => fs.existsSync(path.join(dir, 'fake-slow.running')), { timeout: 20_000 }).toBe(true)
        const at = client.frames.length
        client.send({ type: 'session:submitText', data: 'first', submissionId: 'o-1' })
        client.send({ type: 'session:submitText', data: '/compact', submissionId: 'o-2' })
        // Both wait with Bridge: the command is not typed into agy's own queue.
        expect(await client.next(receipt('o-2'), 20_000, at)).toMatchObject({ state: 'queued', cancelable: true })
        await new Promise((resolve) => setTimeout(resolve, 500))
        expect(fs.existsSync(path.join(dir, 'fake-native-queue.txt'))).toBe(false)
        client.send({ type: 'session:interrupt' })
        await client.next(
          receipt('o-1', (f) => f.state === 'read'),
          20_000,
          at,
        )
        const compacted = await client.next(
          receipt('o-2', (f) => f.committed === true),
          20_000,
          at,
        )
        expect(compacted.warning).toBeUndefined()
        expect(await storedRequests(sessionId)).toEqual(['slow', 'first', '/compact'])
        expect(fs.existsSync(path.join(dir, 'fake-returned-input.txt'))).toBe(false)
      },
      { FAKE_AGY_CANCEL: 'screen' },
    )
  }, 90_000)

  it('keeps a mention sent during a turn and delivers it after Stop instead of losing it in the input line', async () => {
    await withChat(
      { cwd: '/work/mention' },
      async ({ client, sessionId, dir }) => {
        client.send({ type: 'session:submitText', data: 'slow', submissionId: 'm-slow' })
        await expect.poll(() => fs.existsSync(path.join(dir, 'fake-slow.running')), { timeout: 20_000 }).toBe(true)
        const at = client.frames.length
        client.send({ type: 'session:submitText', data: '@notes.txt summarize', submissionId: 'm-1' })
        expect(await client.next(receipt('m-1'), 20_000, at)).toMatchObject({ state: 'queued' })
        await new Promise((resolve) => setTimeout(resolve, 500))
        client.send({ type: 'session:interrupt' })
        const read = await client.next(
          receipt('m-1', (f) => f.state === 'read'),
          20_000,
          at,
        )
        expect(read.uuid).toEqual(expect.any(String))
        expect(await storedRequests(sessionId)).toEqual(['slow', '@notes.txt summarize'])
        // agy puts a line queued in its own queue back into its input on Ctrl+C.
        expect(fs.existsSync(path.join(dir, 'fake-returned-input.txt'))).toBe(false)
      },
      { FAKE_AGY_CANCEL: 'screen' },
    )
  }, 90_000)

  it("holds a message sent while agy's /rewind picker is open and delivers it once the picker closes", async () => {
    await withChat({ cwd: '/work/picker' }, async ({ client, sessionId }) => {
      client.send({ type: 'session:submitText', data: 'first', submissionId: 'p-1' })
      await client.next(receipt('p-1', (f) => f.state === 'read'))
      client.send({ type: 'session:submitText', data: '/rewind', submissionId: 'p-rewind' })
      await client.next((f) => f.type === 'session:output' && String(f.data).includes('Rewind Conversation'))
      const at = client.frames.length
      client.send({ type: 'session:submitText', data: 'not into the picker', submissionId: 'p-2' })
      expect(await client.next(receipt('p-2'), 20_000, at)).toMatchObject({ state: 'queued' })
      // The chat says why it waits; nothing reached agy.
      const waiting = await client.next(
        receipt('p-2', (f) => /picker/.test(f.warning ?? '')),
        20_000,
        at,
      )
      expect(waiting.state).toBe('queued')
      expect(await storedRequests(sessionId)).toEqual(['first'])
      client.send({ type: 'session:input', data: '\x1b' })
      const unchanged = await client.next(receipt('p-rewind', (f) => f.committed === true))
      expect(unchanged.rejected).not.toBe(true)
      await client.next(
        receipt('p-2', (f) => f.state === 'read'),
        20_000,
        at,
      )
      expect(await storedRequests(sessionId)).toEqual(['first', 'not into the picker'])
    })
  }, 90_000)
})
