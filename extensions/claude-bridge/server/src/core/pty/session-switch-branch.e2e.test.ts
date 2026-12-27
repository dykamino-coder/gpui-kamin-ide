import { chat, say, switchTo, teach } from './session-three-engines.test-support'
import fs from 'node:fs'
import { expect, it } from 'vitest'

const ids = (log: string) =>
  log
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).uuid)
    .filter(Boolean)

it.each(['claude', 'codex', 'antigravity'] as const)(
  'branches the running thread after an engine switch (starting with %s)',
  async (first) => {
    const client = await chat(first)
    try {
      if (first !== 'claude') {
        await teach(client, first, 'START')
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
      const prefix = ids(fs.readFileSync(unifiedLogPath(ref), 'utf8'))
      const from = await say(client, '/branch', 'branch')
      const fork = codexBinding(session)!.agent.conversationId()!
      expect(fork).not.toBe(original)
      const branchRef = session.conversation!
      expect(branchRef.id).not.toBe(ref.id)
      expect(new Set(sessionConversationIds(session))).toEqual(new Set([branchRef.id]))
      await client.next(
        (f) => f.type === 'session:conversation-id' && f.conversationId === branchRef.id && !f.continues,
        10_000,
        from,
      )
      await teach(client, 'codex', 'ONLYBRANCH')
      const source = fs.readFileSync(unifiedLogPath(ref), 'utf8')
      expect(source).toContain('BASE')
      expect(source).toContain('RETURN')
      expect(source).not.toContain('ONLYBRANCH')
      const branch = fs.readFileSync(unifiedLogPath(branchRef), 'utf8')
      expect(ids(branch).slice(0, prefix.length)).toEqual(prefix)
      expect(branch).toContain('noted: BASE')
      expect(branch).toContain('RETURN')
      expect(branch).toContain('ONLYBRANCH')
    } finally {
      client.send({ type: 'session:end' })
      client.ws.close()
    }
  },
  120_000,
)
