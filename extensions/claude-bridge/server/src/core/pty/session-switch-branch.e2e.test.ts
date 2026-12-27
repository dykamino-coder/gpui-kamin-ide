import { chat, say, switchTo, teach } from './session-three-engines.test-support'
import fs from 'node:fs'
import { expect, it } from 'vitest'

it.each([false, true])(
  'branches the running thread after an engine switch (round trip %s)',
  async (back) => {
    const client = await chat(back ? 'codex' : 'claude')
    try {
      if (back) {
        await teach(client, 'codex', 'START')
        await switchTo(client, 'claude')
      }
      await teach(client, 'claude', 'BASE')
      const id = await switchTo(client, 'codex')
      await teach(client, 'codex', 'RETURN')
      const { getSession } = await import('./session-core')
      const { codexBinding } = await import('./codex-bindings')
      const { unifiedLogPath } = await import('../conversation/conversation-ref')
      const { sessionConversationIds } = await import('./session-conversation-owner')
      const session = getSession(id)!
      const ref = session.conversation!
      const thread = codexBinding(session)!.agent
      const original = thread.conversationId()
      const from = await say(client, '/branch', 'branch')
      const fork = codexBinding(session)!.agent.conversationId()!
      expect(fork).not.toBe(original)
      expect(new Set(sessionConversationIds(session))).toEqual(new Set([fork]))
      await client.next(
        (f) => f.type === 'session:conversation-id' && f.conversationId === fork && !f.continues,
        10_000,
        from,
      )
      await teach(client, 'codex', 'ONLYBRANCH')
      const source = fs.readFileSync(unifiedLogPath(ref), 'utf8')
      expect(source).toContain('BASE')
      expect(source).toContain('RETURN')
      expect(source).not.toContain('ONLYBRANCH')
      const branch = fs.readFileSync(codexBinding(session)!.transcriptPath, 'utf8')
      expect(branch).toContain('RETURN')
      expect(branch).toContain('ONLYBRANCH')
    } finally {
      client.send({ type: 'session:end' })
      client.ws.close()
    }
  },
  120_000,
)
