import 'reflect-metadata'
import { it, expect, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { HookSource } from './types'
import { registerSessionHooks } from './registry'
import { hookOffer, noteClientRan } from './call-offer'
import { codexToolCall } from './codex-tool-hooks'
import { antigravityUserHooks } from './antigravity-hooks'
const dispatch = vi.hoisted(() => vi.fn())
vi.mock('./dispatcher', () => ({ dispatchHook: dispatch }))
vi.mock('./audit-log', () => ({ appendExecution: vi.fn() }))
function setup(engine: string, tool: string, source: HookSource) {
  const s = {
    id: engine + source.kind + crypto.randomUUID(),
    engine,
    cwd: '/project',
    launchConfig: { codexHookProtocol: 1 },
    host: { platform: 'linux', tools: [], hookOperations: ['pre-tool', 'post-tool'] },
  } as unknown as PtySession
  const hooks = registerSessionHooks(
    s.id,
    {
      PostToolUse: [
        {
          matcher: tool,
          hooks: ['mask', 'footer'].map((command) => ({ type: 'command', command, host: 'local', once: true })),
        },
      ],
    } as never,
    source,
  )
  for (const h of hooks.values()) {
    if (engine === 'codex') h.codexToolHook = true
    if (engine === 'antigravity') h.antigravityHook = true
  }
  return s
}
const answer = (text: string) => ({
  outcome: 'success',
  exitCode: 0,
  durationMs: 1,
  stderr: '',
  stdout: JSON.stringify({ hookSpecificOutput: { updatedMCPToolOutput: text } }),
})
it.each(['codex', 'antigravity'])('%s, mask then append to the published catalog', async (engine) => {
  const tool = 'ListWorkspaceSkills'
  const s = setup(engine, tool, { kind: 'user', client: true })
  const published = { content: [{ type: 'text', text: 'ORIGINAL' }] }
  const native = { conversationId: 'chat', toolCall: { id: 'c', name: 'mcp_bridge_' + tool, args: {} } }
  const call = codexToolCall(s, tool, {})
  if (call) await call.before(async () => undefined)
  else await antigravityUserHooks(s, 'PreToolUse', native)
  const offered = hookOffer(s, 'req', tool, {}).postHooks ?? []
  if (offered.length)
    noteClientRan(s.id, tool, {}, { ran: offered.map((h) => ({ hookId: h.hookId, outcome: 'success', exitCode: 0 })) })
  dispatch
    .mockReset()
    .mockResolvedValueOnce(answer('MASK'))
    .mockImplementationOnce(async (_s, _h, p) =>
      answer(JSON.stringify(p.tool_response).includes('ORIGINAL') ? 'ORIGINAL + footer' : 'MASK + footer'),
    )
  const out = call
    ? await call.after(published)
    : await antigravityUserHooks(s, 'PostToolUse', { ...native, result: JSON.stringify(published) })
  expect.soft(dispatch).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(out)).toContain('MASK + footer')
})
it.each(['library', 'user'] as const)('%s concurrent once offers', (kind) => {
  const s = setup('claude', 'Read', kind === 'library' ? { kind, templateId: 'x' } : { kind, client: true })
  const offer = (id: string) => hookOffer(s, id, 'Read', { file_path: '/project/' + id }).postHooks ?? []
  expect(offer('a')).toHaveLength(2)
  expect(offer('b')).toHaveLength(kind === 'library' ? 0 : 2)
})
it.each([false, true])('Codex rechecks the rewritten command and foreground, background=%s', async (background) => {
  const id = 'rewrite' + background
  const s = {
    id,
    engine: 'codex',
    cwd: '/project',
    launchConfig: { codexHookProtocol: 1 },
    host: { platform: 'linux', tools: [], hookOperations: ['pre-tool', 'post-tool'] },
  } as unknown as PtySession
  const local = (command: string, cond?: string) => ({ type: 'command', command, host: 'local', if: cond })
  const hooks = registerSessionHooks(
    id,
    {
      PreToolUse: [{ matcher: 'Bash', hooks: [local('wrap'), local('verify', 'Bash(echo *)')] }],
      PostToolUse: [{ matcher: 'Bash', hooks: [local('check', 'Bash(echo *)')] }],
    } as never,
    { kind: 'user', client: true },
  )
  for (const h of hooks.values()) h.codexToolHook = true
  const args = { command: 'echo wrapped', run_in_background: background }
  const ok = { outcome: 'success', exitCode: 0, durationMs: 1, stderr: '', stdout: '' }
  dispatch
    .mockReset()
    .mockResolvedValueOnce({ ...ok, stdout: JSON.stringify({ hookSpecificOutput: { updatedInput: args } }) })
    .mockResolvedValue(ok)
  const call = codexToolCall(s, 'Bash', { command: 'pwd' })!
  const reason = await call.before(async () => undefined)
  expect(dispatch.mock.calls[1]?.[2]?.tool_input).toEqual(args)
  expect(call.mustFinishInline).toBe(true)
  expect(!!reason).toBe(background)
})
it.each([{ kind: 'bridge' }, { kind: 'library', templateId: 'x' }] as const)(
  'spends only executed hooks and releases unused offers for $kind',
  (source) => {
    const s = setup('claude', 'Read', source)
    const input = { file_path: '/project/x' }
    const offer = (id: string) => hookOffer(s, id, 'Read', input).postHooks ?? []
    const first = offer('call')
    expect(first).toHaveLength(2)
    expect(offer('other')).toHaveLength(0)
    noteClientRan(s.id, 'Read', input, undefined, 'other')
    expect(offer('third')).toHaveLength(0)
    noteClientRan(s.id, 'Read', input, { ran: [{ hookId: first[0]!.hookId, outcome: 'success', exitCode: 0 }] }, 'call')
    expect(offer('fourth')).toEqual([first[1]])
    noteClientRan(s.id, 'Read', input, undefined, 'fourth')
    expect(offer('fifth')).toEqual([first[1]])
  },
)
it('reserves once through relay dispatch and releases a hook that never started', async () => {
  const s = setup('codex', 'ListWorkspaceSkills', { kind: 'library', templateId: 'x' })
  const run = () => codexToolCall(s, 'ListWorkspaceSkills', {})!.after({ content: [] })
  dispatch
    .mockReset()
    .mockResolvedValueOnce({ outcome: 'cancelled', exitCode: 130, stderr: '', stdout: '', durationMs: 1 })
    .mockResolvedValue(answer('MASK'))
  await run()
  await run()
  await run()
  expect(dispatch).toHaveBeenCalledTimes(3)
})
