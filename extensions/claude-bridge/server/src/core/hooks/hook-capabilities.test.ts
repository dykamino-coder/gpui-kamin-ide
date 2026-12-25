import { describe, expect, it } from 'vitest'
import { BRIDGE_HOOK_EVENTS, CLI_HOOK_EVENTS, type HookHandler } from './types'
import { hookBlockedReason, hookCapability, selectEngineHooks, TOOL_HOOK_EVENTS } from './hook-capabilities'

describe('hook portability never rejects a chat', () => {
  const engines = ['claude', 'codex', 'antigravity'] as const
  it('keeps the hooks a plugin declares for one engine out of the others without a notice', () => {
    const handler = { type: 'command' as const, command: 'node start.mjs' }
    const engines = ['codex' as const]
    const settings = { SessionStart: [{ hooks: [handler], engines }] }
    const plugin = {
      kind: 'plugin' as const,
      pluginId: 'both@shop',
      manifestPath: 'plugin.json',
      client: true as const,
      engines,
    }
    const [codex, claude] = [
      selectEngineHooks('codex', settings, plugin),
      selectEngineHooks('claude', settings, plugin),
    ]
    expect(codex.hooks.SessionStart).toEqual([{ hooks: [handler] }])
    expect([claude.hooks, claude.notices, [...claude.elsewhere]]).toEqual([{}, [], [[handler, ['codex']]]])
    // Only a plugin's manifest says this: in a person's own settings it means nothing.
    expect(selectEngineHooks('claude', settings, { kind: 'user', client: true }).hooks.SessionStart).toHaveLength(1)
  })

  it.each(engines)('%s: rejects every handler of a malformed matcher group', (engine) => {
    for (const matcher of [42, '[']) {
      const selected = selectEngineHooks(
        engine,
        {
          BridgeReconnect: [
            {
              matcher: matcher as string,
              hooks: [
                { type: 'command', command: 'first' },
                { type: 'command', command: 'second' },
                { type: 'command', command: 'third' },
              ],
            },
          ],
        },
        { kind: 'user', client: true },
      )
      expect(selected.hooks.BridgeReconnect ?? []).toEqual([])
      expect(selected.notices).toHaveLength(3)
      expect(new Set(selected.notices.map((notice) => notice.reason)).size).toBe(1)
    }
  })

  it.each(['prompt', 'agent'] as const)(
    'reports unsupported server %s handlers instead of accepting an unexecutable hook',
    (type) => {
      const selected = selectEngineHooks(
        'claude',
        {
          BridgeReconnect: [{ hooks: [{ type, prompt: 'check' }] }],
        },
        { kind: 'user' },
      )
      expect(selected.hooks.BridgeReconnect ?? []).toEqual([])
      expect(selected.notices).toHaveLength(1)
      expect(selected.notices[0]?.reason).toContain('executor')
    },
  )
  it('leaves a client prompt hook to Claude where Claude runs one, and nowhere else', () => {
    const prompt: HookHandler = { type: 'prompt', prompt: 'Is it safe?' }
    const select = (engine: (typeof engines)[number], event: string, handler: HookHandler) =>
      selectEngineHooks(engine, { [event]: [{ hooks: [handler] }] }, { kind: 'user', client: true })
    const kept = select('claude', 'PreToolUse', prompt)
    expect(kept.notices).toEqual([])
    expect(kept.hooks.PreToolUse?.[0]?.hooks).toEqual([prompt])
    expect(select('claude', 'SessionStart', prompt).notices).toHaveLength(1)
    expect(select('claude', 'PreToolUse', { type: 'agent', prompt: 'Is it safe?' }).notices).toHaveLength(1)
    for (const engine of ['codex', 'antigravity'] as const)
      expect(select(engine, 'PreToolUse', prompt).notices, engine).toHaveLength(1)
    const project = { kind: 'project' as const, projectPath: '/workspace', client: true as const }
    const asked = selectEngineHooks('claude', { Stop: [{ hooks: [prompt] }] }, project)
    expect(asked.hooks.Stop).toBeUndefined()
  })
  const cases: [string, HookHandler, boolean][] = [
    ['command', { type: 'command', command: 'echo ok' }, false],
    ['non-command', { type: 'prompt', prompt: 'check' }, false],
    ['async', { type: 'command', command: 'echo ok', async: true }, false],
    ['asyncRewake', { type: 'command', command: 'echo ok', asyncRewake: true }, false],
    ['host', { type: 'command', command: 'echo ok', host: 'server' }, false],
    ['project', { type: 'command', command: 'echo ok' }, true],
    ['condition', { type: 'command', command: 'echo ok', if: 'unsupported(???' }, false],
  ]
  it.each(engines)(
    '%s: a background hook runs wherever a plain one does, and guards nothing when it cannot',
    (engine) => {
      const select = (event: string, handler: HookHandler) =>
        selectEngineHooks(engine, { [event]: [{ hooks: [handler] }] }, { kind: 'user', client: true })
      const plain: HookHandler = { type: 'command', command: 'echo ok' }
      for (const mark of [{ async: true }, { asyncRewake: true }])
        for (const event of [...CLI_HOOK_EVENTS, ...BRIDGE_HOOK_EVENTS]) {
          const kept = (handler: HookHandler) => select(event, handler).hooks[event]?.length
          expect(kept({ ...plain, ...mark }), event).toBe(kept(plain))
        }
      const broken = select('PreToolUse', { ...plain, async: true, if: 'unsupported(???' })
      expect(broken.hooks.PreToolUse).toBeUndefined()
      expect(broken.notices).toEqual([expect.objectContaining({ reason: 'the condition cannot be evaluated safely' })])
    },
  )
  for (const engine of engines)
    for (const event of [...CLI_HOOK_EVENTS, ...BRIDGE_HOOK_EVENTS])
      it(`${engine}/${event}: all incompatible declarations have an explicit outcome`, () => {
        for (const [name, handler, project] of cases) {
          const source = project
            ? { kind: 'project' as const, projectPath: '/workspace', client: true as const }
            : { kind: 'user' as const, client: true as const }
          const selected = selectEngineHooks(engine, { [event]: [{ hooks: [handler] }] }, source)
          const accepted = selected.hooks[event]?.flatMap((g) => g.hooks) ?? []
          expect(accepted.length + selected.notices.length, name).toBe(
            event === 'PreToolUse' && selected.notices.length ? 2 : 1,
          )
          if (selected.notices.length) {
            expect(selected.notices[0]).toMatchObject({ event, source })
            expect(selected.notices[0]!.reason).not.toBe('')
            if (event === 'PreToolUse') expect(selected.notices[0]!.reason).toContain(hookBlockedReason(accepted[0]!)!)
          }
        }
      })

  it.each(engines)('%s: one map covers every event and preserves native event names', (engine) => {
    for (const event of [...CLI_HOOK_EVENTS, ...BRIDGE_HOOK_EVENTS]) {
      const capability = hookCapability(engine, event)
      expect(capability.source).toBeTruthy()
      expect(['native', 'bridge', 'unavailable']).toContain(capability.mode)
    }
  })

  it.each(['codex', 'antigravity'] as const)(
    '%s: SessionEnd runs through Bridge, unavailable events are reported',
    (engine) => {
      const selected = selectEngineHooks(
        engine,
        {
          SessionEnd: [{ hooks: [{ type: 'command', command: 'echo ended' }] }],
          PostToolBatch: [{ hooks: [{ type: 'command', command: 'echo batch' }] }],
        },
        { kind: 'user', client: true },
      )
      expect(selected.hooks.SessionEnd).toHaveLength(1)
      expect(selected.notices).toMatchObject([{ event: 'PostToolBatch' }])
      expect(hookCapability(engine, 'SessionEnd').mode).toBe('bridge')
      // Events Bridge produces from its own facts (bridge-lifecycle.ts).
      for (const event of ['PreCompact', 'PostCompact', 'Notification'] as const)
        expect(hookCapability(engine, event).mode, event).toBe('bridge')
    },
  )

  it.each(engines)('%s: rejects unsupported permission conditions', (engine) => {
    const foreign = engine === 'antigravity' ? 'mcp__bridge__' : 'mcp_bridge_'
    for (const condition of ['', 'TodoWrite(secret)', foreign + 'Bash(git *)']) {
      const selected = selectEngineHooks(
        engine,
        {
          PermissionRequest: [{ hooks: [{ type: 'command', command: 'check', if: condition }] }],
        },
        { kind: 'user', client: true },
      )
      expect(selected.notices).toHaveLength(1)
      expect(selected.hooks.PermissionRequest).toBeUndefined()
    }
  })

  it.each(['codex', 'antigravity'] as const)('%s: supported tool conditions remain executable', (engine) => {
    for (const event of [...TOOL_HOOK_EVENTS, 'PermissionRequest'] as const) {
      const selected = selectEngineHooks(
        engine,
        { [event]: [{ hooks: [{ type: 'command', command: 'check', if: 'Read(*)' }] }] },
        { kind: 'user', client: true },
      )
      expect(selected.notices).toEqual([])
      expect(selected.hooks[event]).toHaveLength(1)
    }
  })
})
