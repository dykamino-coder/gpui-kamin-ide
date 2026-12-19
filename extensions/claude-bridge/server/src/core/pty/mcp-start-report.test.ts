import { afterEach, expect, it } from 'vitest'
import type { PtySession } from '../types/pty'
import { clearHookNotices, hookNoticeEntries } from '../hooks/hook-notices'
import { noteServerStarts, serverStarts } from './mcp-start-report'

const session = { id: 'starts' } as PtySession
afterEach(() => clearHookNotices('starts'))
const failed = {
  id: 'k',
  name: 'kaiten',
  pluginId: 'kaiten@corp',
  stage: 'initialize',
  ok: false,
  reason: "Process exited early (code=1): Error: Cannot find module 'zod'",
  tools: 0,
}

it('turns a server that did not start into one chat notice naming the stage and the reason', () => {
  noteServerStarts(session, [failed, { id: 'g', name: 'github', stage: 'ready', ok: true, tools: 12 }])
  noteServerStarts(session, [failed])
  const text = JSON.stringify(hookNoticeEntries('starts'))
  expect(text).toContain('MCP server kaiten (plugin kaiten@corp)')
  expect(text).toContain(
    "did not complete the MCP handshake: Process exited early (code=1): Error: Cannot find module 'zod'",
  )
  expect(text).toContain('Its tools are not available in this chat')
  expect(text).not.toContain('github')
  // One notice for the repeated failure.
  expect(
    hookNoticeEntries('starts').flatMap((entry) => (entry as { hookSummary?: unknown[] }).hookSummary ?? []),
  ).toHaveLength(1)
  expect(serverStarts(session)).toEqual([failed])
})

it('keeps only well-formed entries of the client report, and nothing for a client that sends none', () => {
  const other = { id: 'other' } as PtySession
  noteServerStarts(other, undefined)
  expect(serverStarts(other)).toBeUndefined()
  noteServerStarts(other, [
    null,
    'x',
    { id: 'a', name: 'a', stage: 'nowhere', ok: false },
    { ...failed, reason: 'r'.repeat(900), tools: -3 },
  ])
  expect(serverStarts(other)).toEqual([{ ...failed, reason: 'r'.repeat(300), tools: 0 }])
  clearHookNotices('other')
})
