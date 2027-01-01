import 'reflect-metadata'
import { afterEach, expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { noticeFailedHooks } from './failed-hook-notice'
import { clearHookNotices, hookNoticeEntries } from './hook-notices'
import { clearSession, registerSessionHooks } from './registry'
import type { HookSource } from './types'

const session = { id: 'failed-hooks', engine: 'claude', ws: null } as unknown as PtySession
const texts = () => hookNoticeEntries(session.id).map((entry) => entry.content)
function register(source: HookSource) {
  const hooks = { PreToolUse: [{ hooks: [{ type: 'command' as const, command: 'node guard.mjs --key secret' }] }] }
  return [...registerSessionHooks(session.id, hooks, source).values()][0]!
}
// The records Claude Code 2.1.354 writes (its transcript, 24.12).
const record = (attachment: Record<string, unknown>) =>
  ({ type: 'attachment', uuid: 'u', attachment: { hookEvent: 'PreToolUse', ...attachment } }) as unknown as JsonlEntry
const failed = (stderr: string, exitCode = 0) => record({ type: 'hook_non_blocking_error', stderr, exitCode })
const url = (id: string) => `http://127.0.0.1:3000/api/hooks/current/PreToolUse/${id}`

afterEach(() => {
  clearSession(session.id)
  clearHookNotices(session.id)
})

it('names the hook that failed and why, once, without its arguments', () => {
  const hook = register({ kind: 'project', projectPath: '/work', client: true, allowed: true })
  hook.failure = { outcome: 'error', exitCode: 1, stderr: 'secret' }
  noticeFailedHooks(session, [
    failed(`HTTP 500 from ${url(hook.id)}`, 500),
    failed(`HTTP 500 from ${url(hook.id)}`, 500),
  ])
  expect(texts()).toEqual([
    'Hook PreToolUse (project) "guard.mjs" failed with exit code 1: the tool call went on without this check.',
  ])
})

it('says which record of the CLI its line is about', () => {
  noticeFailedHooks(session, [failed('socket hang up')])
  expect(hookNoticeEntries(session.id)).toMatchObject([{ hookRecord: 'u' }])
})

it('says so when Bridge gave the CLI no answer at all', () => {
  const hook = register({ kind: 'user', client: true })
  noticeFailedHooks(session, [failed('socket hang up')])
  noticeFailedHooks(session, [failed(`HTTP 409 from ${url(hook.id)}`, 409)])
  noticeFailedHooks(session, [record({ type: 'hook_cancelled', timedOut: true, command: url(hook.id) })])
  expect(texts()).toEqual([
    'Hook PreToolUse (bridge) got no answer from Bridge (socket hang up): the tool call went on without this check.',
    'Hook PreToolUse (user) "guard.mjs" got no answer from Bridge (HTTP 409): the tool call went on without this check.',
    'Hook PreToolUse (user) "guard.mjs" timed out: the tool call went on without this check.',
  ])
})

it("says nothing of a hook that ran, an interrupted turn or Bridge's own observers", () => {
  const hook = register({ kind: 'bridge' })
  noticeFailedHooks(session, [
    record({ type: 'hook_success', exitCode: 0 }),
    record({ type: 'hook_cancelled', command: url('0'.repeat(32)) }),
    failed(`HTTP 500 from ${url(hook.id)}`, 500),
  ])
  expect(texts()).toEqual([])
})
