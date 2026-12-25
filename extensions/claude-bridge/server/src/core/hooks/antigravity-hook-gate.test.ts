import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { clearSession } from './registry'
import { registerAntigravityHooks } from './antigravity-hooks'
import { withAntigravityUserHooks } from './antigravity-hook-gate'
import { hookOffer } from './call-offer'

const state = vi.hoisted(() => ({ root: '', dispatch: vi.fn() }))
vi.mock('./dispatcher', () => ({ dispatchHook: state.dispatch }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (owner: string) => path.join(state.root, owner, 'user'),
  getProjectSyncDir: (owner: string) => path.join(state.root, owner, 'project'),
}))
const session = () =>
  ({
    id: 'alice',
    engine: 'antigravity',
    bearerHash: 'alice',
    tokenId: 'owner-a',
    cwd: '/project',
    launchConfig: { codexHookProtocol: 1 },
    pendingElicitations: new Map(),
  }) as unknown as PtySession
const tool = {
  conversationId: 'native-a',
  toolCall: { id: 'read-a', name: 'mcp_bridge_Read', args: { file_path: '/project/a' } },
}

beforeEach(() => {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-gate-'))
  state.dispatch.mockReset().mockResolvedValue({ exitCode: 0, outcome: 'success', stdout: '', stderr: '' })
})
afterEach(() => {
  clearSession('alice')
  fs.rmSync(state.root, { recursive: true, force: true })
})

it.each(['Status', 'PreInvocation', 'PostInvocation'])(
  'preserves absent %s output without printing empty JSON',
  async (event) => {
    const own = session()
    expect(await withAntigravityUserHooks(own, event, {}, () => undefined)).toBeUndefined()
    const answer = { injectSteps: [{ systemMessage: { systemMessage: 'native context' } }] }
    expect(await withAntigravityUserHooks(own, event, {}, () => answer)).toEqual(answer)
  },
)

// agy's own `force_ask` opens a dialog in its terminal, which the chat does not show.
it("puts a hook's ask on the chat's card, and the call waits for the person", async () => {
  const own = session()
  const settings = { hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'pre' }] }] } }
  fs.mkdirSync(path.join(state.root, 'alice', 'user'), { recursive: true })
  fs.writeFileSync(path.join(state.root, 'alice', 'user', 'settings.json'), JSON.stringify(settings))
  registerAntigravityHooks(own)
  state.dispatch.mockResolvedValue({
    exitCode: 0,
    outcome: 'success',
    stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: 'ask', permissionDecisionReason: 'Check' } }),
    stderr: '',
  })
  const gate = () => ({ decision: 'auto_approve' })
  const run = (signal?: AbortSignal) => withAntigravityUserHooks(own, 'PreToolUse', tool, gate, signal)
  const card = async () => {
    await expect.poll(() => own.pendingElicitations.size).toBe(1)
    return [...own.pendingElicitations.values()][0]!
  }
  const allowed = run()
  expect(await card()).toMatchObject({
    toolName: 'Read',
    permission: { input: tool.toolCall.args, always: false, reason: 'Check' },
  })
  ;(await card()).resolve({ action: 'accept' })
  expect(await allowed).toEqual({ decision: 'auto_approve' })
  expect(hookOffer(own, 'call', 'Read', tool.toolCall.args)).toMatchObject({ confirmed: true })
  const refused = run()
  ;(await card()).resolve({ action: 'deny' })
  expect(await refused).toMatchObject({ decision: 'deny', reason: expect.stringContaining('denied') })
  // agy stopped waiting (the turn was interrupted): the card goes, the call does not run.
  const stop = new AbortController()
  const left = run(stop.signal)
  await card()
  stop.abort()
  expect(await left).toMatchObject({ decision: 'deny' })
  expect(own.pendingElicitations.size).toBe(0)
})
