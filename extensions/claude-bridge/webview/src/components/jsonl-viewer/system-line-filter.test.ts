import { describe, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { countHideableSystemLines, isHideableSystemLine } from './system-line-filter'
import { JsonlEntry } from './JsonlEntry'
import { getRenderModel } from './derived-cache'
import { selectDrawableWindow } from './render-window'

const e = (raw: Record<string, unknown>): JsonlEntryData => raw as unknown as JsonlEntryData
const sys = (uuid: string, extra: Record<string, unknown>) => e({ type: 'system', uuid, ...extra })
const usr = (uuid: string, content: unknown, extra: Record<string, unknown> = {}) =>
  e({ type: 'user', uuid, message: { role: 'user', content }, ...extra })
const asst = (uuid: string, content: unknown, extra: Record<string, unknown> = {}) =>
  e({ type: 'assistant', uuid, message: { role: 'assistant', content, ...extra } })

describe('isHideableSystemLine', () => {
  it.each<[string, JsonlEntryData]>([
    [
      'system/hook_summary divider',
      sys('s-hook', {
        subtype: 'hook_summary',
        engine: 'antigravity',
        hookSummary: [{ kind: 'session-end', event: 'SessionEnd', source: 'user', reason: 'did not finish' }],
        content: '1 SessionEnd hook did not finish on antigravity.',
      }),
    ],
    [
      'system/compact_boundary divider',
      sys('s-compact', {
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        compactMetadata: { trigger: 'auto', preTokens: 100000, postTokens: 12000 },
      }),
    ],
    ['system/away_summary card', sys('s-away', { subtype: 'away_summary', content: 'Finished tests while away.' })],
    ['system/history_boundary card', sys('s-hist', { subtype: 'history_boundary', content: 'History transferred' })],
    ['system/informational card', sys('s-info-sub', { subtype: 'informational', content: 'Permissions reset' })],
    ['system/stop_hook_summary with content', sys('s-stop', { subtype: 'stop_hook_summary', content: 'Hook output' })],
    ['generic system hook execution notice', sys('s-hex', { content: 'Hook SessionStart (user) timed out.' })],
    ['system info notice', sys('s-info', { level: 'info', content: 'Interrupted by user', interruptedByUser: true })],
    [
      'system warning notice (reconnect/restart/stall)',
      sys('s-warn', { level: 'warning', content: 'The ChatGPT app-server stopped. Restarting it…' }),
    ],
    ['user/isCompactSummary card', usr('u-compact', 'Summary of earlier discussion', { isCompactSummary: true })],
    [
      'attachment/edited_text_file card',
      e({ type: 'attachment', uuid: 'a-edit', attachment: { type: 'edited_text_file', filename: 'src/app.ts' } }),
    ],
    [
      'user <task-notification> record',
      usr(
        'u-ntf',
        '<task-notification><task-id>t1</task-id><status>completed</status><summary>Done</summary></task-notification>',
      ),
    ],
    [
      'system <task-notification> record',
      sys('s-ntf', {
        content:
          '<task-notification><task-id>t2</task-id><status>running</status><summary>Wait</summary></task-notification>',
      }),
    ],
  ])('hides %s', (_label, row) => {
    expect(isHideableSystemLine(row)).toBe(true)
    expect(JsonlEntry({ entry: row })).not.toBeNull()
  })

  it.each<[string, JsonlEntryData]>([
    ['user prompt', usr('u1', 'Hello')],
    ['user GoalResultBlock', usr('u-goal', '{"goal":"Ship","status":"done","summary":"All green"}')],
    [
      'attachment/queued_command user prompt',
      e({ type: 'attachment', uuid: 'a-q', attachment: { type: 'queued_command', prompt: 'Next step' } }),
    ],
    ['user Unknown command warning', usr('u-unk', 'Unknown command: /nope')],
    ['user teammate message', usr('u-team', '<teammate-message teammate_id="worker">Ready</teammate-message>')],
    ['user unmerged tool_result', usr('u-tr', [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }])],
    ['assistant message', asst('a1', [{ type: 'text', text: 'Here is the fix' }])],
    ['assistant stop/refusal notice', asst('a-ref', [], { stop_reason: 'refusal' })],
    [
      'tool_group card',
      e({
        type: 'tool_group',
        uuid: 'tg1',
        _groupEntries: [asst('a-t', [{ type: 'tool_use', id: '1', name: 'Read', input: {} }])],
      }),
    ],
    [
      'system/local_command slash-command output',
      sys('s-local', { subtype: 'local_command', content: 'Session renamed to "Fix auth bug"' }),
    ],
    [
      'system/engine_switch',
      sys('s-sw', { subtype: 'engine_switch', engine: 'codex', model: 'gpt-5', content: '→ GPT-5' }),
    ],
    [
      'system/model_fallback',
      sys('s-fb', { subtype: 'model_fallback', originalModel: 'claude-opus', fallbackModel: 'claude-sonnet' }),
    ],
    ['Codex model reroute', sys('s-rr', { level: 'info', content: 'Model rerouted from gpt-5 to gpt-5-mini (load)' })],
    ['system/api_error', sys('s-api', { subtype: 'api_error', error: { type: 'rate_limit_error' } })],
    [
      'system/init MCP startup error',
      sys('s-init', { subtype: 'init', mcp_server_errors: [{ name: 'db', error: 'ENOENT' }] }),
    ],
    ['system level=error', sys('s-err', { level: 'error', content: 'RESOURCE_EXHAUSTED (429): quota exceeded' })],
    [
      'system/hook_summary of a refused project hook',
      sys('s-refused', {
        subtype: 'hook_summary',
        engine: 'claude',
        hookSummary: [
          {
            kind: 'hook',
            event: 'PreCompact',
            source: 'project',
            reason: 'project commands require a reviewed user or plugin declaration',
          },
        ],
        content: '1 hook will not run on claude. Chat remains available.',
      }),
    ],
    [
      'system/hook_summary of a skipped configuration component',
      sys('s-skipped', {
        subtype: 'hook_summary',
        hookSummary: [{ kind: 'component', source: 'commands/broken.md', reason: 'unreadable' }],
        content: '1 configuration component skipped. Chat remains available.',
      }),
    ],
  ])('keeps %s visible', (_label, row) => {
    expect(isHideableSystemLine(row)).toBe(false)
    expect(JsonlEntry({ entry: row })).not.toBeNull()
  })

  it.each(['codex', 'antigravity'])('keeps unsupported user events in system lines on %s', (engine) => {
    const hooks = ['PermissionRequest', 'TaskCompleted', 'TeammateIdle'].map(event => ({
      kind: 'hook', event, source: 'user', reason: 'this engine has no equivalent event',
    }))
    const summary = (items: unknown[]) => sys('compat', { subtype: 'hook_summary', engine, hookSummary: items })
    expect(isHideableSystemLine(summary(hooks))).toBe(true)
    expect(JsonlEntry({ entry: summary(hooks) })).not.toBeNull()
    for (const extra of [
      { ...hooks[0], reason: 'the hook command is empty or invalid' },
      { ...hooks[1], source: 'project' },
      { ...hooks[0], event: 'PreToolUse' },
      { kind: 'component', source: 'broken.md', reason: 'unreadable' },
    ]) expect(isHideableSystemLine(summary([...hooks, extra]))).toBe(false)
  })

  it('never counts non-rendering bookkeeping rows as hidden system lines', () => {
    const nonRendering: JsonlEntryData[] = [
      e({ type: 'ai-title', uuid: 'b1' }),
      sys('b2', { subtype: 'turn_duration' }),
      sys('b3', { subtype: 'away_summary', content: '' }),
      sys('b4', { subtype: 'init' }),
      sys('b5', { subtype: 'hook_summary', hookSummary: [] }),
      e({ type: 'attachment', uuid: 'b6', attachment: { type: 'task_reminder' } }),
      usr('b7', '   ', { isCompactSummary: true }),
    ]
    for (const row of nonRendering) expect(isHideableSystemLine(row)).toBe(false)
    expect(countHideableSystemLines(nonRendering)).toBe(0)
  })

  it('computes systemLineCount on RenderModel and omits consecutive hidden lines without gaps', () => {
    const u1 = usr('u1', 'Hi')
    const h1 = sys('h1', {
      subtype: 'hook_summary',
      parentUuid: 'u1',
      hookSummary: [{ kind: 'session-end', event: 'SessionEnd', source: 'user', reason: 'timeout' }],
    })
    const h2 = sys('h2', {
      subtype: 'hook_summary',
      parentUuid: 'u1',
      hookSummary: [{ kind: 'session-end', event: 'SessionEnd', source: 'user', reason: 'timeout' }],
    })
    const a1 = e({
      type: 'assistant',
      uuid: 'a1',
      parentUuid: 'u1',
      message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Hello!' }] },
    })

    const model = getRenderModel('tab-filter-test', [u1, h1, h2, a1], [], 0, 1)
    expect(model.visibleMerged).toHaveLength(4)
    expect(model.systemLineCount).toBe(2)

    const displayed = model.visibleMerged.filter((row) => !isHideableSystemLine(row))
    const win = selectDrawableWindow(displayed, 150, (row) =>
      JsonlEntry({ entry: row, toolResults: model.toolResults }),
    )
    expect(win.drawn.map((d) => displayed[d.index]!.uuid)).toEqual(['u1', 'a1'])
    expect(win.nullRows).toBe(0)
  })
})
