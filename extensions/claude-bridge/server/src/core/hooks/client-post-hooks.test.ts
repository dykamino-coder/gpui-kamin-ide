import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { clearSession, registerSessionHooks } from './registry'
import { noteClientRan, ranOnClient, takeClientRan } from './client-post-hooks'
import { hookOffer, taskOffer } from './call-offer'
import { withClientGaps } from './client-post-hooks'
import { selectEngineHooks } from './hook-capabilities'
import { peekServerStartNote } from '../pty/mcp-start-report'
import type { RegisteredHook } from './types'

vi.mock('./audit-log', () => ({ appendExecution: vi.fn() }))

const ENGINES = { claude: undefined, codex: 'codexToolHook', antigravity: 'antigravityHook' } as const
const session = (engine: keyof typeof ENGINES) =>
  ({
    id: `s-${engine}`,
    engine,
    cwd: '/project',
    launchConfig: { codexHookProtocol: 1 },
    host: { tools: [], platform: 'linux', place: 'the client host', hookOperations: ['pre-tool', 'post-tool'] },
  }) as unknown as PtySession
afterEach(() => Object.keys(ENGINES).forEach((engine) => clearSession(`s-${engine}`)))

/** The session's hooks, marked as its engine registers them. */
function register(own: PtySession, mark: string | undefined, extra: Record<string, unknown> = {}) {
  const command = (name: string, more = {}) => ({ type: 'command', command: name, ...more })
  const hooks = registerSessionHooks(
    own.id,
    {
      PostToolUse: [
        {
          matcher: 'Bash',
          hooks: [command('mask'), command('later', { async: true }), command('wake', { asyncRewake: true })],
        },
        { matcher: 'Write', hooks: [command('other-tool')] },
      ],
      PostToolUseFailure: [{ matcher: 'mcp__user-tools__Bash', hooks: [command('on-failure', extra)] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [command('before')] }],
    } as never,
    { kind: 'user', client: true },
  )
  const list = [...hooks.values()]
  for (const hook of list) if (mark) (hook as unknown as Record<string, boolean>)[mark] = true
  const id = (name: string) => list.find((hook) => (hook.handler as { command?: string }).command === name)!.id
  return { list: list as RegisteredHook[], id }
}

describe.each(Object.entries(ENGINES))('%s', (engine, mark) => {
  it('hands the client the post hooks of the call, and each engine skips each of them exactly once', () => {
    const own = session(engine as keyof typeof ENGINES)
    const { id } = register(own, mark)
    const offer = hookOffer(own, 'call', 'Bash', { command: 'ls' })
    // Post hooks of this tool only; not the background ones, not PreToolUse.
    expect(offer.postHooks?.map((hook) => hook.command)).toEqual(['mask', 'on-failure'])
    expect(offer.postHooks?.[0]).toMatchObject({
      event: 'PostToolUse',
      required: mark !== undefined,
      payload: { hook_event_name: 'PostToolUse', tool_name: 'mcp__user-tools__Bash', cwd: '/project' },
    })
    expect(hookOffer(own, 'call', 'Read', {}).postHooks).toBeUndefined()

    noteClientRan(own.id, 'Bash', { command: 'ls', flags: { a: 1, b: 2 } }, { ran: [{ hookId: id('mask') }] })
    // Argument order does not matter; another call's arguments do.
    expect(takeClientRan(own.id, id('mask'), 'Bash', { command: 'ls', flags: { a: 1 } })).toBe(false)
    expect(takeClientRan(own.id, id('on-failure'), 'Bash', { flags: { b: 2, a: 1 }, command: 'ls' })).toBe(false)
    expect(takeClientRan(own.id, id('mask'), 'Bash', { flags: { b: 2, a: 1 }, command: 'ls' })).toBe(true)
    expect(takeClientRan(own.id, id('mask'), 'Bash', { flags: { b: 2, a: 1 }, command: 'ls' })).toBe(false)
  })
})

it("answers Claude's native relay as done for a hook the client ran, by the CLI's tool name", () => {
  const own = session('claude')
  const { id } = register(own, undefined)
  noteClientRan(own.id, 'Bash', { command: 'ls' }, { ran: [{ hookId: id('mask'), outcome: 'success', exitCode: 0 }] })
  const payload = { hook_event_name: 'PostToolUse', tool_name: 'mcp__user-tools__Bash', tool_input: { command: 'ls' } }
  expect(ranOnClient(own.id, id('mask'), payload as never)).toMatchObject({ exitCode: 0, stdout: '' })
  expect(ranOnClient(own.id, id('mask'), payload as never)).toBeUndefined()
})

it("takes from the client's report only this session's post hooks", () => {
  const own = session('codex')
  const { id } = register(own, 'codexToolHook')
  noteClientRan(own.id, 'Bash', {}, { ran: [{ hookId: id('before') }, { hookId: 'unknown' }, 'junk', null] })
  noteClientRan(own.id, 'Bash', {}, 'not a report')
  expect(takeClientRan(own.id, id('before'), 'Bash', {})).toBe(false)
  expect(takeClientRan(own.id, 'unknown', 'Bash', {})).toBe(false)
})

it('runs a once hook one time per session: on the client, held while a call has it, never again by a relay', () => {
  const own = session('antigravity')
  const { id } = register(own, 'antigravityHook', { once: true })
  const names = (input: Record<string, unknown>) =>
    hookOffer(own, 'call', 'Bash', input).postHooks?.map((hook) => hook.command)
  expect(names({ n: 1 })).toEqual(['mask', 'on-failure'])
  // Held by the first call: a concurrent call does not get it, and a relay does not run it.
  expect(names({ n: 2 })).toEqual(['mask'])
  expect(takeClientRan(own.id, id('on-failure'), 'mcp__user-tools__Bash', { n: 2 })).toBe(true)
  // The first call reports it ran: spent for the session.
  noteClientRan(own.id, 'Bash', { n: 1 }, { ran: [{ hookId: id('on-failure') }] })
  expect(takeClientRan(own.id, id('on-failure'), 'mcp__user-tools__Bash', { n: 1 })).toBe(true)
  expect(names({ n: 3 })).toEqual(['mask'])
  expect(takeClientRan(own.id, id('on-failure'), 'mcp__user-tools__Bash', { n: 3 })).toBe(true)
})

it('releases a once hook the client did not run, and a relay that runs it first spends it for the client', () => {
  const own = session('codex')
  const { id } = register(own, ENGINES.codex, { once: true })
  expect(hookOffer(own, 'call', 'Bash', { n: 1 }).postHooks?.map((hook) => hook.command)).toEqual([
    'mask',
    'on-failure',
  ])
  // Settled without running it: free again.
  noteClientRan(own.id, 'Bash', { n: 1 }, { ran: [] })
  // A relay runs it first (a call the client did not hold), so the client is never offered it.
  expect(takeClientRan(own.id, id('on-failure'), 'Write', { n: 2 })).toBe(false)
  expect(hookOffer(own, 'call', 'Bash', { n: 3 }).postHooks?.map((hook) => hook.command)).toEqual(['mask'])
  expect(takeClientRan(own.id, id('on-failure'), 'Write', { n: 4 })).toBe(true)
})

it('offers the post hooks with a background task call too, and the engine then skips the hook the client ran', () => {
  const own = session('codex')
  const { id } = register(own, ENGINES.codex)
  const input = { command: 'build', run_in_background: true }
  const offer = taskOffer(own, { taskId: 'task-1', toolName: 'Bash', input })
  expect(offer.postHooks?.map((hook) => hook.command)).toEqual(['mask', 'on-failure'])
  noteClientRan(own.id, 'Bash', input, { ran: [{ hookId: id('mask') }] })
  expect(takeClientRan(own.id, id('mask'), 'mcp__user-tools__Bash', input)).toBe(true)
  expect(takeClientRan(own.id, id('on-failure'), 'mcp__user-tools__Bash', input)).toBe(false)
})

describe('hook operations the client declares (PP-4)', () => {
  const settings = {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'before' }] }],
    PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mask' }] }],
  } as never
  const gaps = (
    engine: 'codex' | 'claude',
    own: Partial<PtySession>,
    source = { kind: 'user', client: true } as const,
  ) =>
    withClientGaps(engine, selectEngineHooks(engine, settings, source), own as PtySession).map((n) => [
      n.event,
      n.reason,
    ])

  it('reads an older client from its flags, and names each hook it cannot run before the first call', () => {
    // Older than PP-1: protocol v1 only, no list.
    const older = gaps('codex', { launchConfig: { codexHookProtocol: 1 } } as never)
    expect(older).toEqual([['PostToolUse', expect.stringContaining('the result reaches the Bridge server first')]])
    // Older still: no protocol at all.
    expect(gaps('codex', {}).map(([event]) => event)).toEqual(['PreToolUse', 'PostToolUse'])
    // A client that declares both: nothing to say.
    expect(
      gaps('codex', { host: { tools: [], platform: 'linux', place: 'p', hookOperations: ['pre-tool', 'post-tool'] } }),
    ).toEqual([])
  })

  it('queues the gap for a Claude plugin hook when its settings are written for an older client', async () => {
    const { rewriteHooksForCli } = await import('./proxy-rewriter')
    const { hookNoticeEntries, clearHookNotices } = await import('./hook-notices')
    const plugin = { kind: 'plugin', plugin: 'p', client: true } as never
    rewriteHooksForCli('pp4-claude-old', settings, plugin, {})
    expect(JSON.stringify(hookNoticeEntries('pp4-claude-old'))).toContain('the result reaches the Bridge server first')
    const current = { host: { tools: [], platform: 'linux', place: 'p', hookOperations: ['pre-tool', 'post-tool'] } }
    rewriteHooksForCli('pp4-claude-new', settings, plugin, current as never)
    expect(JSON.stringify(hookNoticeEntries('pp4-claude-new'))).not.toContain(
      'the result reaches the Bridge server first',
    )
    clearHookNotices('pp4-claude-old')
    clearHookNotices('pp4-claude-new')
  })

  it('applies the post-tool gap on Claude only to plugin hooks, as PP-1 requires them', () => {
    expect(gaps('claude', {})).toEqual([])
    expect(gaps('claude', {}, { kind: 'plugin', pluginId: 'p@m' } as never).map(([event]) => event)).toEqual([
      'PostToolUse',
    ])
  })

  it('does not offer post hooks to a client that cannot run them, so the relay keeps them', () => {
    const own = { ...session('codex'), host: undefined } as unknown as PtySession
    register(own, ENGINES.codex)
    expect(hookOffer(own, 'call', 'Bash', { command: 'ls' }).postHooks).toBeUndefined()
  })
})

it('tells the model once, through the start-report note, which plugin hook the client cannot run (PP-4)', () => {
  const settings = { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'count' }] }] } as never
  const plugin = { kind: 'plugin', pluginId: 't188ok@t188local', manifestPath: '/plugins/t188ok' } as const
  const older = { launchConfig: { codexHookProtocol: 1 } } as never
  withClientGaps('codex', selectEngineHooks('codex', settings, plugin), older, 'gap-model')
  withClientGaps('codex', selectEngineHooks('codex', settings, plugin), older, 'gap-model')
  const note = peekServerStartNote({ id: 'gap-model' } as PtySession, 'hello')
  expect(note?.text.match(/Bridge note:/g)).toHaveLength(1)
  expect(note?.text).toContain('a PostToolUse hook of plugin t188ok@t188local does not run as it needs in this chat')
  expect(note?.text).toContain('the result reaches the Bridge server first')
  note?.accepted()
  expect(peekServerStartNote({ id: 'gap-model' } as PtySession, 'hello')).toBeNull()
  // Without a session id (a preview of the selection) nothing is queued.
  withClientGaps('codex', selectEngineHooks('codex', settings, plugin), older)
  expect(peekServerStartNote({ id: 'gap-model' } as PtySession, 'hello')).toBeNull()
})
