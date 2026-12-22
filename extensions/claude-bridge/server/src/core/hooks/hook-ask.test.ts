import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dispatchHook } from './dispatcher'
import { clearSession } from './registry'
import { clearHookNotices } from './hook-notices'
import { codexToolCall, registerCodexToolHooks } from './codex-tool-hooks'
import { askForHook } from './hook-ask'
import { sendToClient } from '../pty/session-io'
import { runObservedLifecycle } from './bridge-lifecycle'
import type { PtySession } from '../types/pty'

const paths = vi.hoisted(() => ({ home: '' }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (owner: string) => path.join(paths.home, owner),
  getProjectSyncDir: (owner: string, project: string) => path.join(paths.home, owner, project),
  syncTurnedOff: () => false,
}))
vi.mock('./dispatcher', () => ({ dispatchHook: vi.fn() }))
vi.mock('../pty/session-io', () => ({ sendToClient: vi.fn(() => true) }))
vi.mock('./bridge-lifecycle', () => ({ runObservedLifecycle: vi.fn(async () => undefined) }))

let session: PtySession
const settings = (command: string) =>
  fs.writeFileSync(
    path.join(paths.home, 'owner', 'settings.json'),
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] } }),
  )
const hookSays = (output: Record<string, unknown>) =>
  vi.mocked(dispatchHook).mockResolvedValue({
    exitCode: 0,
    outcome: 'success',
    stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...output } }),
    stderr: '',
    durationMs: 1,
  })
const ask = { permissionDecision: 'ask', permissionDecisionReason: 'This deletes the build. Sure?' }
/** The call as the MCP gateway puts it through the hooks. */
const callBash = (input: Record<string, unknown>, signal = new AbortController().signal) =>
  codexToolCall(session, 'Bash', input)!.before((tool, given, reason) =>
    askForHook(session, tool, given, reason, signal),
  )
const card = async () => {
  await expect.poll(() => session.pendingElicitations.size).toBe(1)
  return [...session.pendingElicitations.values()][0]!
}

beforeEach(() => {
  paths.home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-hook-ask-'))
  fs.mkdirSync(path.join(paths.home, 'owner', 'a'), { recursive: true })
  fs.writeFileSync(path.join(paths.home, 'owner', 'a', 'codex-tool-hooks.json'), '[]')
  settings('guard')
  session = {
    id: 'ask',
    bearerHash: 'owner',
    cwd: 'a',
    engine: 'codex',
    launchConfig: { codexHookProtocol: 1 },
    pendingElicitations: new Map(),
  } as unknown as PtySession
  registerCodexToolHooks(session)
  vi.mocked(sendToClient).mockClear()
})
afterEach(() => {
  clearSession(session.id)
  clearHookNotices(session.id)
  fs.rmSync(paths.home, { recursive: true, force: true })
})

it('shows the reason and the final arguments on a permission card and runs the call once allowed', async () => {
  hookSays({ ...ask, updatedInput: { command: 'rm -rf dist' } })
  const input: Record<string, unknown> = { command: 'rm -rf .' }
  const before = callBash(input)
  const shown = await card()
  expect(shown).toMatchObject({
    toolName: 'Bash',
    message: 'This deletes the build. Sure?',
    permission: { input: { command: 'rm -rf dist' }, always: false, reason: 'This deletes the build. Sure?' },
  })
  expect(vi.mocked(sendToClient).mock.calls[0]![1]).toMatchObject({ type: 'elicitation:request', toolName: 'Bash' })
  expect(runObservedLifecycle).toHaveBeenCalledWith(
    session,
    expect.objectContaining({ event: 'Notification', notificationType: 'permission_prompt' }),
  )
  shown.resolve({ action: 'accept' })
  expect(await before).toBeUndefined()
  expect(input).toEqual({ command: 'rm -rf dist' })
})

it.each(['deny', 'dismiss'] as const)('does not run the call when the card is answered with %s', async (action) => {
  hookSays(ask)
  const before = callBash({ command: 'ls' })
  ;(await card()).resolve({ action })
  expect(await before).toBe('PreToolUse (Bash): the user denied the confirmation the hook asked for. Tool was not run.')
})

it('withdraws the card when the turn is stopped, and the call does not run', async () => {
  hookSays(ask)
  const stop = new AbortController()
  const before = callBash({ command: 'ls' }, stop.signal)
  await card()
  stop.abort()
  expect(await before).toContain('was not answered. Tool was not run.')
  expect(session.pendingElicitations.size).toBe(0)
  expect(sendToClient).toHaveBeenLastCalledWith(undefined, expect.objectContaining({ type: 'elicitation:resolved' }))
})

it('denies without a card in a chat that is set not to ask', async () => {
  session.launchConfig!.workspacePermission = 'dontAsk'
  hookSays(ask)
  expect(await callBash({ command: 'ls' })).toBe(
    'PreToolUse (Bash): the hook asks for a confirmation, and this chat is set not to ask (This deletes the build. Sure?). Tool was not run.',
  )
  expect(sendToClient).not.toHaveBeenCalled()
})

it('does not take an approval given after the hooks changed', async () => {
  hookSays(ask)
  const before = callBash({ command: 'ls' })
  const shown = await card()
  settings('another guard')
  registerCodexToolHooks(session)
  shown.resolve({ action: 'accept' })
  expect(await before).toContain('hook configuration changed')
})
