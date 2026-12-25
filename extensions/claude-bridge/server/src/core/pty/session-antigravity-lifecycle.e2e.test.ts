import { idleForAnHour } from '../../../test-support/idle-hour'
import { withChat, storedRequests, receipt } from './session-antigravity-fixture.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Antigravity chat over the Bridge session WebSocket', () => {
  it.each(['root', 'foreign'])(
    'changes rewind identity only for the root proven by this process log (%s)',
    async (stream) => {
      await withChat(
        { cwd: '/work/rewind-root' },
        async ({ client, dir, sessionId }) => {
          const { getSession } = await import('./session-core')
          const { nativeTranscriptPath } = await import('../conversation/native-paths')
          const session = getSession(sessionId)!
          client.send({ type: 'session:submitText', data: 'first', submissionId: 'fork-first' })
          await client.next(receipt('fork-first', (f) => f.state === 'read'))
          await client.next((f) => f.type === 'session:output' && String(f.data).includes('turn-end first'))
          const before = session.cliConversationId!
          const oldJournal = session.jsonlWatcher?.getFilePath()
          client.send({ type: 'session:submitText', data: '/rewind', submissionId: 'fork-rewind' })
          await client.next((f) => f.type === 'session:output' && String(f.data).includes('Rewind Conversation'))
          client.send({ type: 'session:input', data: '\x1b[A\r' })
          await expect.poll(() => fs.existsSync(path.join(dir, 'fake-rewound.txt')), { timeout: 60_000 }).toBe(true)
          expect(client.frames.some(receipt('fork-rewind', (f) => f.committed === true))).toBe(false)
          client.send({ type: 'session:input', data: '\x15after fork\r' })
          await client.next((f) => f.type === 'session:output' && String(f.data).includes('turn-end after fork'))
          if (stream === 'foreign') {
            expect(session.cliConversationId).toBe(before)
            expect(session.jsonlWatcher?.getFilePath()).toBe(oldJournal)
            expect(client.frames.some(receipt('fork-rewind', (f) => f.committed === true))).toBe(false)
          } else {
            await client.next(receipt('fork-rewind', (f) => f.committed === true))
            expect(session.cliConversationId).not.toBe(before)
            const journal = nativeTranscriptPath({
              settingsDir: session.settingsDir,
              nativeId: session.cliConversationId,
            })!
            await expect.poll(() => session.jsonlWatcher?.getFilePath()).toBe(journal)
            expect(journal).not.toBe(oldJournal)
            await expect.poll(() => fs.readFileSync(journal, 'utf8')).toContain('Fake response: after fork')
          }
        },
        { FAKE_AGY_REWIND_FORK: stream, FAKE_AGY_FILLED_PROMPT: '1' },
      )
    },
    90_000,
  )

  it('puts an idle chat to sleep and wakes it on the same agy conversation by the next message', async () => {
    const { getSession } = await import('./session-core')
    await withChat({ cwd: '/work/sleep' }, async ({ client, sessionId }) => {
      client.send({ type: 'session:submitText', data: 'before sleep', submissionId: 'h-1' })
      await client.next(receipt('h-1', (f) => f.state === 'read'))
      const first = getSession(sessionId)!
      const conversation = first.cliConversationId
      expect(conversation).toEqual(expect.any(String))
      const at = client.frames.length
      // An hour later the chat is idle; what its last turn still settles only delays the sleep.
      await expect
        .poll(() => idleForAnHour(sessionId).then(() => first.state !== 'running' || !!first.hibernating), {
          timeout: 60_000,
        })
        .toBe(true)
      await client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep', 20_000, at)
      await expect.poll(() => first.state, { timeout: 60_000 }).toBe('exited')
      client.send({ type: 'session:submitText', data: 'after sleep', submissionId: 'h-2' })
      const restarted = await client.next((f) => f.type === 'session:restarted', 30_000, at)
      const read = await client.next(
        receipt('h-2', (f) => f.state === 'read'),
        30_000,
        at,
      )
      expect(read.uuid).toEqual(expect.any(String))
      const woken = getSession(restarted.sessionId)!
      expect(woken.cliConversationId).toBe(conversation)
      expect(woken.settingsDir).toBe(first.settingsDir)
      const argv = JSON.parse(fs.readFileSync(path.join(woken.settingsDir, 'fake-args.json'), 'utf8')) as string[]
      expect(argv).toEqual(expect.arrayContaining(['--conversation', conversation!]))
    })
  }, 240_000)
  it.each([false, true])(
    'closes a declined /compact (prompt marker: %s) and settles the next command separately',
    async (promptMarker) => {
      await withChat(
        { cwd: '/work/nothing' },
        async ({ client }) => {
          client.send({ type: 'session:submitText', data: '/compact', submissionId: 'k-1' })
          const declined = await client.next(receipt('k-1', (f) => f.state === 'cancelled'))
          expect(declined.warning).toMatch(/nothing to compact/i)
          client.send({ type: 'session:submitText', data: 'hello', submissionId: 'k-hello' })
          await client.next(receipt('k-hello', (f) => f.state === 'read'))
          client.send({ type: 'session:submitText', data: '/compact', submissionId: 'k-2' })
          await client.next(receipt('k-2', (f) => f.committed === true))
          expect(client.frames.some(receipt('k-1', (f) => f.committed === true))).toBe(false)
        },
        { FAKE_AGY_PROMPT_REFUSAL: promptMarker ? '1' : '' },
      )
    },
    90_000,
  )

  it('closes a second declined /compact whose refusal agy repaints at the same place', async () => {
    await withChat(
      { cwd: '/work/nothing-twice' },
      async ({ client }) => {
        client.send({ type: 'session:submitText', data: '/compact', submissionId: 'r-1' })
        expect((await client.next(receipt('r-1', (f) => f.state === 'cancelled'))).warning).toMatch(
          /nothing to compact/i,
        )
        // The old refusal is still on screen; agy draws the same one again.
        client.send({ type: 'session:submitText', data: '/compact', submissionId: 'r-2' })
        const second = await client.next(
          receipt('r-2', (f) => f.state === 'cancelled'),
          15_000,
        )
        expect(second.warning).toMatch(/nothing to compact/i)
        expect(second.rejected).toBe(true)
        // The queue goes on; after a turn there is something to compact again.
        client.send({ type: 'session:submitText', data: 'hello', submissionId: 'r-hello' })
        await client.next(receipt('r-hello', (f) => f.state === 'read'))
        client.send({ type: 'session:submitText', data: '/compact', submissionId: 'r-3' })
        await client.next(receipt('r-3', (f) => f.committed === true))
      },
      { FAKE_AGY_REFUSAL_IN_PLACE: '1' },
    )
  }, 240_000)

  it("leaves no draft behind arrows pressed in agy's picker that Esc closed", async () => {
    await withChat({ cwd: '/work/arrows' }, async ({ client, sessionId }) => {
      client.send({ type: 'session:submitText', data: 'first', submissionId: 'a-1' })
      await client.next(receipt('a-1', (f) => f.state === 'read'))
      client.send({ type: 'session:submitText', data: '/rewind', submissionId: 'a-rewind' })
      await client.next((f) => f.type === 'session:output' && String(f.data).includes('Rewind Conversation'))
      client.send({ type: 'session:input', data: '\x1b[A' })
      await new Promise((resolve) => setTimeout(resolve, 200))
      client.send({ type: 'session:input', data: '\x1b' })
      const unchanged = await client.next(receipt('a-rewind', (f) => f.committed === true))
      expect(unchanged.rejected).not.toBe(true)
      const at = client.frames.length
      client.send({ type: 'session:submitText', data: 'after the picker', submissionId: 'a-2' })
      await client.next(
        receipt('a-2', (f) => f.state === 'read'),
        20_000,
        at,
      )
      expect(client.frames.slice(at).some(receipt('a-2', (f) => /draft/.test(f.warning ?? '')))).toBe(false)
      expect(await storedRequests(sessionId)).toEqual(['first', 'after the picker'])
    })
  }, 240_000)
  it('answers chat help locally and delivers the following question without opening a terminal panel', async () => {
    await withChat({ cwd: '/work/help' }, async ({ client, sessionId }) => {
      client.send({ type: 'session:submitText', data: 'first', submissionId: 'w-1' })
      await client.next(receipt('w-1', (f) => f.state === 'read'))
      client.send({ type: 'session:submitText', data: '/help', submissionId: 'w-help' })
      const help = await client.next(receipt('w-help', (f) => f.state === 'read'))
      expect(help.localResponseKind).toBe('session-help')
      expect(help.committed).toBe(true)
      expect(client.frames.some((f) => f.type === 'session:output' && String(f.data).includes('Shortcuts:'))).toBe(
        false,
      )
      const at = client.frames.length
      client.send({ type: 'session:submitText', data: 'after help\nстрока 🪵', submissionId: 'w-2' })
      await client.next(
        receipt('w-2', (f) => f.state === 'read'),
        20_000,
        at,
      )
      expect(await storedRequests(sessionId)).toEqual(['first', 'after help\nстрока 🪵'])
    })
  }, 240_000)
})
