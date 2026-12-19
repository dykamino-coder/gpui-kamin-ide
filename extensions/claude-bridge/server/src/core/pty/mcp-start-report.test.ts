import { afterEach, expect, it } from 'vitest'
import type { PtySession } from '../types/pty'
import { clearHookNotices, hookNoticeEntries } from '../hooks/hook-notices'
import { noteServerStarts, peekServerStartNote, serverStarts } from './mcp-start-report'
import { PROJECT_SESSION_TOOLS } from '../project-sessions/tools'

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

it('names a registered tool the gateway refuses to offer, with the reason, once', () => {
  const refused = { id: 'refused' } as PtySession
  const taken = PROJECT_SESSION_TOOLS[0]!.name
  const tools = [{ name: 'lookup' }, { name: 'lookup' }, { name: taken }, { name: 'fine' }]
  noteServerStarts(refused, undefined, tools)
  noteServerStarts(refused, undefined, tools)
  const text = JSON.stringify(hookNoticeEntries('refused'))
  expect(text).toContain('MCP tool lookup')
  expect(text).toContain('another server registered the same name first')
  expect(text).toContain(`MCP tool ${taken}`)
  expect(text).toContain('its name is taken by a Bridge tool')
  expect(text).not.toContain('MCP tool fine')
  expect(
    hookNoticeEntries('refused').flatMap((entry) => (entry as { hookSummary?: unknown[] }).hookSummary ?? []),
  ).toHaveLength(2)
  clearHookNotices('refused')
})

it('tells the model once, in its next turn, which server did not start', () => {
  const told = { id: 'told' } as PtySession
  noteServerStarts(told, [failed])
  expect(peekServerStartNote(told, '/compact')).toBeNull()
  const note = peekServerStartNote(told, 'hello')
  expect(note?.text).toContain(
    'Bridge note: MCP server kaiten (plugin kaiten@corp) started but did not complete the MCP handshake',
  )
  // Not yet delivered: the next attempt carries the same line.
  expect(peekServerStartNote(told, 'hello')?.text).toBe(note?.text)
  note?.accepted()
  expect(peekServerStartNote(told, 'hello')).toBeNull()
  // The same failure reported again is not news.
  noteServerStarts(told, [failed])
  expect(peekServerStartNote(told, 'hello')).toBeNull()
  clearHookNotices('told')
})

it('says nothing about a server held for its first call: it has not failed', () => {
  const held = { id: 'held' } as PtySession
  noteServerStarts(held, [{ id: 'l', name: 'lazy', pluginId: 'p@local', stage: 'spawn', ok: true, tools: 1 }])
  expect(hookNoticeEntries('held')).toEqual([])
  expect(peekServerStartNote(held, 'hello')).toBeNull()
  clearHookNotices('held')
})

it('names a connected server that offers no tools, in the chat and to the model, once', () => {
  const empty = { id: 'empty' } as PtySession
  const start = { id: 'e', name: 't188empty', pluginId: 'p@local', stage: 'ready', ok: true, tools: 0 }
  noteServerStarts(empty, [start])
  noteServerStarts(empty, [start])
  const text = JSON.stringify(hookNoticeEntries('empty'))
  expect(text).toContain('MCP server t188empty (plugin p@local)')
  expect(text).toContain('connected but offers no tools')
  expect(
    hookNoticeEntries('empty').flatMap((entry) => (entry as { hookSummary?: unknown[] }).hookSummary ?? []),
  ).toHaveLength(1)
  const note = peekServerStartNote(empty, 'hello')
  expect(note?.text).toContain('Bridge note: MCP server t188empty (plugin p@local) is connected but offers no tools.')
  note?.accepted()
  noteServerStarts(empty, [start])
  expect(peekServerStartNote(empty, 'hello')).toBeNull()
  clearHookNotices('empty')
})
