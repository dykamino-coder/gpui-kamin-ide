import { expect, it, vi } from 'vitest'
import { openSessionRecord } from '../host/session-record.js'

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
