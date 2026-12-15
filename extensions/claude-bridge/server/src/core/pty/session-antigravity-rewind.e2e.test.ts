import { Client, port, withChat, receipt, upload } from './session-antigravity-fixture'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Antigravity chat over the Bridge session WebSocket', () => {
  it("settles the chat's /compact by agy's compaction step and marks it manual", async () => {
    await withChat({ cwd: '/work/compact' }, async ({ client }) => {
      client.send({ type: 'session:submitText', data: 'hello', submissionId: 'c-hello' })
      await client.next(receipt('c-hello', (f) => f.state === 'read'))
      const at = client.frames.length
      client.send({ type: 'session:submitText', data: '/compact', submissionId: 'c-compact' })
      const done = await client.next(
        receipt('c-compact', (f) => f.committed === true),
        20_000,
        at,
      )
      expect(done.warning).toBeUndefined()
      const boundary = await client.next(
        (f) => f.type === 'jsonl:entries' && (f.entries ?? []).some((e: any) => e.subtype === 'compact_boundary'),
        20_000,
        at,
      )
      const entry = boundary.entries.find((e: any) => e.subtype === 'compact_boundary')
      expect(entry.compactMetadata).toEqual({ trigger: 'manual' })
    })
  }, 90_000)

  it.each([
    [false, false],
    [true, false],
    // agy rewriting its transcript in place, not shorter than before (ag-rewind-transcript).
    [false, true],
  ])(
    "confirms agy's rewind from history, including a filled prompt without the shortcut hint (%s, rewritten %s)",
    async (filledPrompt, rewrite) => {
      const third = rewrite ? `third ${'x'.repeat(600)}` : 'third'
      await withChat(
        { cwd: '/work/rewind' },
        async ({ client, dir }) => {
          const entries = () => client.frames.filter((f) => f.type === 'jsonl:entries').flatMap((f) => f.entries ?? [])
          const prompt = (text: string) =>
            entries().filter((e: any) => e.type === 'user' && e.message?.content?.[0]?.text === text)
          for (const [text, id] of [
            ['first', 'r-1'],
            ['second', 'r-2'],
          ]) {
            client.send({ type: 'session:submitText', data: text, submissionId: id })
            await client.next(receipt(id!, (f) => f.state === 'read'))
            await expect.poll(() => JSON.stringify(entries()), { timeout: 20_000 }).toContain(`Fake response: ${text}`)
          }
          client.send({ type: 'session:submitText', data: '/rewind', submissionId: 'r-rewind' })
          await client.next((f) => f.type === 'session:output' && String(f.data).includes('Rewind Conversation'))
          // In agy's picker: one up from "(current)" is "second", then Enter.
          client.send({ type: 'session:input', data: '\x1b[A' })
          await new Promise((resolve) => setTimeout(resolve, 200))
          client.send({ type: 'session:input', data: '\r' })
          await expect.poll(() => fs.existsSync(path.join(dir, 'fake-rewound.txt')), { timeout: 20_000 }).toBe(true)
          // Native Reverted + matching stream prove selection before new text.
          await client.next(receipt('r-rewind', (f) => f.committed === true))
          if (filledPrompt) {
            // The native console has put the selected message in its editor.
            // Editing and submitting it must confirm rewind without an empty footer.
            client.send({ type: 'session:input', data: `\x15${third}\r` })
          } else {
            client.send({ type: 'session:submitText', data: third, submissionId: 'r-3' })
            await client.next(
              receipt('r-3', (f) => f.state === 'read'),
              20_000,
            )
          }
          await expect.poll(() => JSON.stringify(entries()), { timeout: 20_000 }).toContain(`Fake response: ${third}`)
          await client.next(receipt('r-rewind', (f) => f.committed === true))
          const [second] = prompt('second')
          const [again] = prompt(third)
          // A sibling of the message rewound to: the chat drops the branch left behind.
          expect(again.parentUuid).toBe(second.parentUuid)
          expect(again.uuid).not.toBe(second.uuid)
        },
        { FAKE_AGY_FILLED_PROMPT: filledPrompt ? '1' : '', FAKE_AGY_REWIND_REWRITE: rewrite ? '1' : '' },
      )
    },
    90_000,
  )

  it.each(['applied', 'new conversation', 'unchanged'])(
    'settles a rewind once and replays its final receipt after client reload: %s',
    async (outcome) => {
      await upload('tok-a', 'project', { projectPath: '/work/rewind-reload', plugins: {} })
      await withChat(
        { cwd: '/work/rewind-reload', codexHookProtocol: 1 },
        async ({ client, dir, sessionId }) => {
          const { getSession } = await import('./session-core')
          const session = getSession(sessionId)!
          for (const text of ['first', 'second']) {
            client.send({ type: 'session:submitText', data: text, submissionId: `reload-${text}` })
            await client.next((f) => f.type === 'session:output' && String(f.data).includes(`turn-end ${text}`))
          }
          const before = session.cliConversationId!
          client.send({ type: 'session:submitText', data: '/rewind', submissionId: 'reload-rewind' })
          await client.next((f) => f.type === 'session:output' && String(f.data).includes('Rewind Conversation'))
          const up = outcome === 'unchanged' ? '' : outcome === 'applied' ? '\x1b[A' : '\x1b[A\x1b[A'
          client.send({ type: 'session:input', data: `${up}\r` })
          if (outcome !== 'unchanged') {
            await expect.poll(() => fs.existsSync(path.join(dir, 'fake-rewound.txt')), { timeout: 20_000 }).toBe(true)
            client.send({ type: 'session:input', data: '\x15after rewind\r' })
            await client.next((f) => f.type === 'session:output' && String(f.data).includes('turn-end after rewind'))
          }
          const final = receipt('reload-rewind', (f) => f.committed === true)
          const settled = await client.next(final)
          if (outcome === 'unchanged') {
            expect(settled.rejected).not.toBe(true)
            client.send({ type: 'session:submitText', data: 'after unchanged', submissionId: 'reload-next' })
            await client.next((f) => f.type === 'session:output' && String(f.data).includes('turn-end after unchanged'))
          }
          expect(client.frames.filter(final)).toHaveLength(1)
          expect(session.cliConversationId === before).toBe(outcome !== 'new conversation')
          client.close()
          await expect.poll(() => session.detachedAt).toBeTruthy()
          const resumed = await Client.open(port)
          try {
            resumed.send({
              type: 'session:resume',
              token: 'tok-a',
              conversationId: session.cliConversationId,
              codexHookProtocol: 1,
              protocolVersion: 1,
            })
            expect(await resumed.next((f) => f.type === 'session:created' || f.type === 'session:error')).toMatchObject(
              {
                type: 'session:created',
                reattached: true,
              },
            )
            expect(await resumed.next(final)).toMatchObject({
              snapshot: true,
            })
            expect(resumed.frames.filter(final)).toHaveLength(1)
            expect(resumed.frames.some(receipt('reload-rewind', (f) => f.state === 'queued'))).toBe(false)
          } finally {
            resumed.send({ type: 'session:end' })
            resumed.close()
          }
        },
        { FAKE_AGY_REWIND_CURRENT: '1', FAKE_AGY_REWIND_FORK: outcome === 'new conversation' ? 'root' : '' },
      )
    },
    90_000,
  )
})
