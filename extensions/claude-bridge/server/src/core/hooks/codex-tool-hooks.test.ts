import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dispatchHook } from './dispatcher'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { clearHookNotices, hookNoticeEntries } from './hook-notices'
import { codexToolCall, HOOK_SYNC_ERROR, registerCodexToolHooks } from './codex-tool-hooks'
import { hookOffer, noteClientRan } from './call-offer'
import type { PtySession } from '../types/pty'
import type { HookExecutionResult } from './types'

const paths = vi.hoisted(() => ({ home: '', off: new Set<string>() }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (owner: string) => path.join(paths.home, owner),
  getProjectSyncDir: (owner: string, project: string) => path.join(paths.home, owner, project),
  syncTurnedOff: (owner: string | undefined) => !!owner && paths.off.has(owner),
}))
vi.mock('./dispatcher', () => ({ dispatchHook: vi.fn() }))
const unasked = async () => 'no question was expected'
const local = { type: 'command', command: 'reviewed-guard' }
const success = { exitCode: 0, outcome: 'success' as const, stdout: '', stderr: '', durationMs: 1 }
const chat = (id: string, owner: string, cwd: string, protocol?: number) =>
  ({
    id,
    bearerHash: owner,
    cwd,
    engine: 'codex',
    launchConfig: { codexHookProtocol: protocol },
  }) as PtySession
let sessions: [PtySession, PtySession, PtySession]
function write(parts: string[], data: unknown, file = 'settings.json') {
  const folder = path.join(paths.home, ...parts)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, file), JSON.stringify(data))
}
function guard(event: string, matcher: string) {
  return { hooks: { [event]: [{ matcher, hooks: [local] }] } }
}
beforeEach(() => {
  sessions = [chat('one', 'owner', 'a', 1), chat('two', 'owner', 'b'), chat('three', 'other', 'a')]
  paths.home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-tool-hooks-'))
  fs.mkdirSync(path.join(paths.home, 'owner', 'a'), { recursive: true })
  fs.writeFileSync(path.join(paths.home, 'owner', 'a', 'codex-tool-hooks.json'), '[]')
  vi.mocked(dispatchHook).mockReset().mockResolvedValue(success)
})
afterEach(() => {
  sessions.forEach((s) => {
    clearSession(s.id)
    clearHookNotices(s.id)
  })
  fs.rmSync(paths.home, { recursive: true, force: true })
})

describe('workspace tool hook policy', () => {
  it.each(['claude', 'antigravity'])('isolates %s declarations while its SessionEnd drains', async (previous) => {
    const [a] = sessions
    write(['owner'], guard('PreToolUse', 'PowerShell'))
    registerCodexToolHooks(a)
    const old = registerSessionHooks(
      a.id,
      { PostToolUse: [{ matcher: 'PowerShell', hooks: [{ type: 'command', command: 'old' }] }] },
      { kind: 'user', client: true },
    )
    if (previous === 'antigravity') {
      for (const hook of old.values()) {
        hook.antigravityHook = true
        hook.codexToolHook = true
      }
    }
    const call = codexToolCall(a, 'PowerShell', { command: 'echo test', run_in_background: true })!
    expect(call.mustFinishInline).toBe(false)
    expect(await call.before(unasked)).toBeUndefined()
    expect(await call.after(success)).toBe(success)
    expect(dispatchHook).toHaveBeenCalledTimes(1)
    expect(vi.mocked(dispatchHook).mock.calls[0]![2].hook_event_name).toBe('PreToolUse')
  })

  it('isolates projects and owners, preserves neutral legacy sessions, and blocks a matching legacy command', async () => {
    write(['owner', 'a'], guard('PreToolUse', 'Grep'))
    write(['owner'], guard('PreToolUse', 'Read'))
    for (const session of sessions) registerCodexToolHooks(session)
    const [a, b, c] = sessions
    expect(await codexToolCall(a, 'Grep', {})?.before(unasked)).toContain('once they are allowed')
    expect(hookNoticeEntries(a.id)).toEqual([
      expect.objectContaining({ content: expect.stringContaining('project commands') }),
    ])
    expect(codexToolCall(b, 'Grep', {})).toBeUndefined()
    expect(await codexToolCall(b, 'Read', {})?.before(unasked)).toContain('update the client')
    expect(codexToolCall(c, 'Read', {})).toBeUndefined()
    expect(dispatchHook).not.toHaveBeenCalled()
    expect(await codexToolCall(a, 'Read', {})?.before(unasked)).toBeUndefined()
    expect(dispatchHook).toHaveBeenCalledOnce()
    expect(codexToolCall({ ...a, engine: 'claude' }, 'Read', {})).toBeUndefined()
  })

  it('runs only the project hooks that the person allowed', async () => {
    const [a, b] = sessions
    write(['owner', 'a'], guard('PreToolUse', 'Grep'), 'allowed-hooks.json')
    write(['owner', 'b'], { ...guard('PreToolUse', 'Grep'), allowed: true })
    for (const session of [a, b]) registerCodexToolHooks(session)
    const registered = (session: typeof a) => listSession(session.id).map((hook) => hook.blockedReason)
    expect(registered(a)).toEqual([undefined])
    expect(registered(b)).toEqual([expect.stringContaining('once they are allowed')])
  })

  it('uses the exact project plugin snapshot even when other projects and a legacy user index have the same plugin', async () => {
    const [a, b] = sessions
    b.launchConfig!.codexHookProtocol = 1
    const declaration = (matcher: string) => [
      { id: 'sample@local', sourceRoot: 'sample', ...guard('PreToolUse', matcher) },
    ]
    fs.writeFileSync(path.join(paths.home, 'owner', 'plugins.json'), JSON.stringify(declaration('Glob')))
    fs.writeFileSync(path.join(paths.home, 'owner', 'a', 'codex-tool-hooks.json'), JSON.stringify(declaration('Read')))
    fs.mkdirSync(path.join(paths.home, 'owner', 'b'), { recursive: true })
    fs.writeFileSync(path.join(paths.home, 'owner', 'b', 'codex-tool-hooks.json'), '[]')
    registerCodexToolHooks(a)
    registerCodexToolHooks(b)
    expect(codexToolCall(a, 'Read', {})).toBeDefined()
    expect(codexToolCall(b, 'Read', {})).toBeUndefined()
    expect(codexToolCall(a, 'Glob', {})).toBeUndefined()
    expect(codexToolCall(b, 'Glob', {})).toBeUndefined()
    fs.unlinkSync(path.join(paths.home, 'owner', 'b', 'codex-tool-hooks.json'))
    expect(() => registerCodexToolHooks(b)).not.toThrow()
    expect(await codexToolCall(b, 'Read', {})?.before(unasked)).toContain(HOOK_SYNC_ERROR)
    expect(hookNoticeEntries(b.id)).toEqual([
      expect.objectContaining({ content: expect.stringContaining('Missing snapshot') }),
    ])
    // The owner turned synchronisation off: no snapshot is expected, and no guard denies tools.
    clearSession(b.id)
    paths.off.add('owner')
    registerCodexToolHooks(b)
    expect(codexToolCall(b, 'Read', {})).toBeUndefined()
    paths.off.clear()
  })

  it('honors a user policy when only the project disabled its hooks', async () => {
    const a = sessions[0]!
    write(['owner'], guard('PreToolUse', 'Read'))
    write(['owner', 'a'], { ...guard('PreToolUse', 'Grep'), disableAllHooks: true })
    registerCodexToolHooks(a)
    expect(codexToolCall(a, 'Grep', {})).toBeUndefined()
    await codexToolCall(a, 'Read', {})?.before(unasked)
    expect(dispatchHook).toHaveBeenCalledOnce()
  })

  it('keeps guarded command results in the foreground so the post hook sees the output before release', async () => {
    const a = sessions[0]!
    write(['owner'], guard('PostToolUse', 'Bash'))
    registerCodexToolHooks(a)
    const background = codexToolCall(a, 'Bash', { command: 'echo sample', run_in_background: true })!
    expect(background.mustFinishInline).toBe(true)
    expect(await background.before(unasked)).toContain('foreground')
    expect(await codexToolCall(a, 'Bash', { command: 'echo sample' })?.before(unasked)).toBeUndefined()
  })

  it.each(['timeout', 'error', 'cancelled'] as const)(
    'withholds tool execution and results for a %s hook',
    async (outcome) => {
      const a = sessions[0]!
      const group = [{ matcher: 'Read', hooks: [local] }]
      write(['owner'], { hooks: { PreToolUse: group, PostToolUse: group, PostToolUseFailure: group } })
      registerCodexToolHooks(a)
      vi.mocked(dispatchHook).mockResolvedValue({ ...success, outcome, exitCode: 1 })
      const invoke = codexToolCall(a, 'Read', {})!
      expect(await invoke.before(unasked)).toContain('Tool was not run')
      expect(await invoke.after({ content: [] })).toMatchObject({ isError: true })
      expect(await invoke.after({ isError: true })).toMatchObject({ isError: true })
      expect(vi.mocked(dispatchHook).mock.calls.map((c) => c[2].hook_event_name)).toEqual([
        'PreToolUse',
        'PostToolUse',
        'PostToolUseFailure',
      ])
    },
  )

  it('detects policy changes while a hook is pending and invalidates malformed snapshots until repaired', async () => {
    const a = sessions[0]!
    write(['owner'], guard('PreToolUse', 'Read'))
    registerCodexToolHooks(a)
    let complete!: (r: HookExecutionResult) => void
    vi.mocked(dispatchHook).mockReturnValue(
      new Promise((resolve) => {
        complete = resolve
      }),
    )
    const pending = codexToolCall(a, 'Read', {})!.before(unasked)
    write(['owner'], guard('PreToolUse', 'Write'))
    registerCodexToolHooks(a)
    complete(success)
    expect(await pending).toContain('configuration changed')
    write(['owner'], { hooks: { PreToolUse: [{ matcher: 'Read', hooks: null }] } })
    expect(() => registerCodexToolHooks(a)).not.toThrow()
    expect(await codexToolCall(a, 'Read', {})?.before(unasked)).toContain('the hook handler must be an object')
    expect(codexToolCall(a, 'Write', {})).toBeUndefined()
    write(['owner'], {})
    registerCodexToolHooks(a)
    expect(codexToolCall(a, 'Read', {})).toBeUndefined()
  })

  it.each([
    { type: 'prompt', prompt: 'protect writes' },
    { ...local, host: 'server' },
    { ...local, if: 'unsupported(???' },
    { ...local, command: '' },
  ])('keeps chat registration available without authorizing a tool whose guard is unusable: %j', async (handler) => {
    const a = sessions[0]!
    write(['owner'], {
      hooks: {
        PreToolUse: [
          { matcher: 'Write', hooks: [handler] },
          { matcher: 'Read', hooks: [local] },
        ],
      },
    })
    expect(() => registerCodexToolHooks(a)).not.toThrow()
    expect(await codexToolCall(a, 'Write', {})?.before(unasked)).toContain('Tool was not run')
    expect(dispatchHook).not.toHaveBeenCalled()
    expect(await codexToolCall(a, 'Read', {})?.before(unasked)).toBeUndefined()
    expect(dispatchHook).toHaveBeenCalledOnce()
    expect(hookNoticeEntries(a.id)).toHaveLength(1)
  })
})

describe('a hook decision on Codex', () => {
  const answer = (output: unknown) => ({ ...success, stdout: JSON.stringify(output) })
  it.each([true, false])('rechecks conditions and foreground after a rewrite (background %s)', async (background) => {
    const a = sessions[0]!
    const conditional = { ...local, command: 'conditional', if: 'Bash(echo *)' }
    write(['owner'], {
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [local, conditional] }],
        PostToolUse: [{ matcher: 'Bash', hooks: [conditional] }],
      },
    })
    registerCodexToolHooks(a)
    vi.mocked(dispatchHook).mockResolvedValueOnce(
      answer({
        hookSpecificOutput: {
          updatedInput: { command: 'echo ok', run_in_background: background },
        },
      }),
    )
    const call = codexToolCall(a, 'Bash', { command: 'pwd' })!
    const refused = await call.before(unasked)
    if (background) expect(refused).toContain('foreground')
    else {
      expect(refused).toBeUndefined()
      expect(dispatchHook).toHaveBeenCalledTimes(2)
      await call.after({ content: [] })
      expect(dispatchHook).toHaveBeenCalledTimes(3)
    }
    expect(call.mustFinishInline).toBe(true)
  })

  it('runs a user settings post hook with once on every matching call', async () => {
    const a = sessions[0]!
    write(['owner'], {
      hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ ...local, once: true, if: 'Bash(echo *)' }] }] },
    })
    registerCodexToolHooks(a)
    for (const command of ['pwd', 'echo first', 'echo second']) {
      const call = codexToolCall(a, 'Bash', { command })!
      expect(await call.before(unasked)).toBeUndefined()
      await call.after({ content: [] })
    }
    expect(vi.mocked(dispatchHook).mock.calls.map((call) => call[2].tool_input)).toEqual([
      { command: 'echo first' },
      { command: 'echo second' },
    ])
  })

  it('masks the published catalog once, after authorization', async () => {
    const a = sessions[0]!
    a.host = { tools: [], platform: 'linux', place: 'the client host', hookOperations: ['pre-tool', 'post-tool'] }
    write(['owner'], guard('PostToolUse', 'ListWorkspaceSkills'))
    registerCodexToolHooks(a)
    const call = codexToolCall(a, 'ListWorkspaceSkills', {})!
    expect(hookOffer(a, 'request', 'ListWorkspaceSkills', {}).postHooks).toBeUndefined()
    vi.mocked(dispatchHook).mockResolvedValueOnce(answer({ hookSpecificOutput: { updatedToolOutput: 'MASK' } }))
    const result = { content: [{ type: 'text', text: 'published' }] }
    expect(await call.after(result)).toEqual({ content: [{ type: 'text', text: 'MASK' }] })
    expect(dispatchHook).toHaveBeenCalledOnce()
    expect(vi.mocked(dispatchHook).mock.calls[0]![2]).toMatchObject({ tool_response: result })
  })

  it('runs the command a wrapping hook gives, with its context, and replaces a result a masking hook gives', async () => {
    const [a] = sessions
    write(['owner'], {
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [local] }],
        PostToolUse: [{ matcher: 'Bash', hooks: [local] }],
      },
    })
    registerCodexToolHooks(a)
    vi.mocked(dispatchHook)
      .mockResolvedValueOnce(
        answer({
          hookSpecificOutput: { updatedInput: { command: 'wrap ls' }, additionalContext: 'Wrapped by the plugin.' },
        }),
      )
      .mockResolvedValueOnce(answer({ hookSpecificOutput: { updatedToolOutput: 'masked' } }))
    const input: Record<string, unknown> = { command: 'ls', description: 'list' }
    const call = codexToolCall(a, 'Bash', input)!
    expect(await call.before(unasked)).toBeUndefined()
    // The call goes on with the hook's arguments; the client checks its permissions on those.
    expect(input).toEqual({ command: 'wrap ls' })
    const raw = { content: [{ type: 'text', text: 'SECRET' }] }
    expect(await call.after(raw)).toEqual({
      content: [
        { type: 'text', text: 'masked' },
        { type: 'text', text: 'Hook context: Wrapped by the plugin.' },
      ],
    })
    const post = vi.mocked(dispatchHook).mock.calls[1]![2]
    expect(post.tool_input).toEqual({ command: 'wrap ls' })
  })

  it('denies when a hook gives no decision', async () => {
    const [a] = sessions
    write(['owner'], guard('PreToolUse', 'Bash'))
    registerCodexToolHooks(a)
    vi.mocked(dispatchHook).mockResolvedValueOnce({ ...success, stdout: '{broken' })
    expect(await codexToolCall(a, 'Bash', { command: 'ls' })!.before(unasked)).toBe(
      'PreToolUse (Bash): invalid hook output. Tool was not run.',
    )
  })

  it('does not run again a post hook the client already ran on the result (PP-1)', async () => {
    const [a] = sessions
    a!.host = { tools: [], platform: 'linux', place: 'the client host', hookOperations: ['pre-tool', 'post-tool'] }
    write(['owner'], guard('PostToolUse', 'Bash'))
    registerCodexToolHooks(a)
    const offered = hookOffer(a, 'call', 'Bash', { command: 'ls' }).postHooks!
    expect(offered).toEqual([expect.objectContaining({ required: true, codexToolHook: expect.any(Object) })])
    noteClientRan(a.id, 'Bash', { command: 'ls' }, { ran: [{ hookId: offered[0]!.hookId }] })
    const masked = { content: [{ type: 'text', text: 'masked on the client' }] }
    expect(await codexToolCall(a, 'Bash', { command: 'ls' })!.after(masked)).toBe(masked)
    expect(dispatchHook).not.toHaveBeenCalled()
    // A later call alike that did not pass the client runs its hook here.
    vi.mocked(dispatchHook).mockResolvedValueOnce(success)
    await codexToolCall(a, 'Bash', { command: 'ls' })!.after(masked)
    expect(dispatchHook).toHaveBeenCalledOnce()
  })
})

describe('a plugin removed while its chat is open', () => {
  const plugin = (id: string, events: string[]) => ({
    id: `${id}@local`,
    sourceRoot: id,
    hooks: Object.fromEntries(
      events.map((event) => [event, [{ matcher: 'Read', hooks: [{ ...local, command: id }] }]]),
    ),
  })
  const publish = (...plugins: object[]) => {
    write(['owner', 'a'], plugins, 'codex-tool-hooks.json')
    registerCodexToolHooks(sessions[0]!)
  }
  const asked = () => vi.mocked(dispatchHook).mock.calls.map((call) => call[2].hook_event_name)

  it('leaves the call under way to the hooks that stay', async () => {
    const both = ['PreToolUse', 'PostToolUse']
    publish(plugin('gone', both), plugin('stays', both))
    let answer!: (r: HookExecutionResult) => void
    vi.mocked(dispatchHook).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const call = codexToolCall(sessions[0]!, 'Read', {})!
    const before = call.before(unasked)
    publish(plugin('stays', both))
    answer({ ...success, outcome: 'error', exitCode: 1, stderr: 'its files are gone' })
    expect(await before).toBeUndefined()
    const result = { content: [] }
    expect(await call.after(result)).toBe(result)
    expect(asked()).toEqual(['PreToolUse', 'PreToolUse', 'PostToolUse'])
    publish()
    expect(codexToolCall(sessions[0]!, 'Read', {})).toBeUndefined()
  })

  it('still stops a call its hook had refused, and one that a new hook must check', async () => {
    publish(plugin('gone', ['PreToolUse']))
    const during = async (change: () => void, result: HookExecutionResult) => {
      vi.mocked(dispatchHook).mockImplementationOnce(async () => (change(), result))
      return codexToolCall(sessions[0]!, 'Read', {})!.before(unasked)
    }
    expect(await during(() => publish(), { ...success, exitCode: 2, stderr: 'not this file' })).toContain(
      'not this file',
    )
    publish(plugin('gone', ['PreToolUse']))
    expect(await during(() => publish(plugin('new', ['PreToolUse'])), success)).toContain('configuration changed')
  })
})
