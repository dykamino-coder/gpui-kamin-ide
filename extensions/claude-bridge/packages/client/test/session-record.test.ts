import { expect, it, vi } from 'vitest'
import { openSessionRecord, sessionRecordOf } from '../host/session-record.js'

const base = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential', engine: 'claude', model: 'profile-model' } as const
function tabs() {
  return { createTab: vi.fn((..._args: unknown[]) => 'created'), resumeSession: vi.fn((..._args: unknown[]) => 'resumed') }
}

it('resumes a remembered conversation under its label, with its permissions', () => {
  const t = tabs()
  expect(openSessionRecord(t, base, { cwd: '/w', conversationId: 'c1', title: 'Fix the build', engine: 'codex',
    workspacePermission: 'ask', permissionSelection: { mode: 'ask' } }, { background: true })).toBe('resumed')
  expect(t.resumeSession).toHaveBeenCalledWith(
    { ...base, cwd: '/w', engine: 'codex', conversationId: 'c1', sessionLabel: 'Fix the build' },
    { background: true, workspacePermission: 'ask', permissionSelection: { mode: 'ask' } })
  expect(t.createTab).not.toHaveBeenCalled()
})

it('starts a new chat in its folder when it never had a conversation', () => {
  const t = tabs()
  expect(openSessionRecord(t, base, { cwd: '/w', title: 'unused for a new chat', model: 'gpt-x' })).toBe('created')
  expect(t.createTab).toHaveBeenCalledWith({ ...base, cwd: '/w', model: 'gpt-x' },
    { workspacePermission: undefined, permissionSelection: undefined })
})

it('a field the record names replaces the base even when unset; an absent one keeps it', () => {
  const t = tabs()
  openSessionRecord(t, base, { cwd: '/w', engine: undefined, model: undefined })
  expect(t.createTab.mock.calls[0][0]).toEqual({ ...base, cwd: '/w', engine: undefined, model: undefined })
  openSessionRecord(t, base, { cwd: '/w' })
  expect(t.createTab.mock.calls[1][0]).toEqual({ ...base, cwd: '/w' })
})

it('projects a saved chat one way, the choice mode deciding whether an unset engine and model clear the profile', () => {
  const saved = { cwd: '/w', conversationId: 'c1', sessionTitle: 'T', engine: 'codex' as const, model: 'gpt-x', effort: 'high',
    workspacePermission: 'ask', permissionSelection: { mode: 'ask' } }
  const whole = { cwd: '/w', conversationId: 'c1', title: 'T', engine: 'codex', model: 'gpt-x', effort: 'high',
    workspacePermission: 'ask', permissionSelection: { mode: 'ask' } }
  expect(sessionRecordOf(saved, 'inherit')).toEqual(whole)
  expect(sessionRecordOf(saved, 'replace')).toEqual(whole)
  // An older record: no engine, model or effort, a null conversation.
  const old = { cwd: '/w', conversationId: null }
  const inherit = sessionRecordOf(old, 'inherit')
  const replace = sessionRecordOf(old, 'replace')
  expect('engine' in inherit || 'model' in inherit || 'effort' in inherit).toBe(false)
  expect('engine' in replace && 'model' in replace).toBe(true)
  expect('effort' in replace).toBe(false)
  const t = tabs()
  openSessionRecord(t, base, inherit)
  openSessionRecord(t, base, replace)
  expect(t.createTab.mock.calls.map(([config]) => config)).toEqual([
    { ...base, cwd: '/w' },
    { ...base, cwd: '/w', engine: undefined, model: undefined },
  ])
  // A choice too long or empty is not a choice; the host checks the folder.
  expect(sessionRecordOf({ cwd: 'rel', model: 'x'.repeat(257), effort: '' }, 'inherit', (dir) => `/root/${dir}`))
    .toEqual({ cwd: '/root/rel', conversationId: undefined, title: undefined, workspacePermission: undefined, permissionSelection: undefined })
})