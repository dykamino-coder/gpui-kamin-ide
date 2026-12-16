import { root, stepLine, project } from './antigravity-test-env.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_STEP_TYPES, bridgeToolName, stepKind } from './antigravity-steps'

describe('Antigravity transcript projection', () => {
  it('places every actionable step type of agy 1.5.24 and shows an unknown one as an unsupported step', () => {
    for (const type of ANTIGRAVITY_STEP_TYPES.filter((type) => type !== 'UNSPECIFIED')) {
      fs.rmSync(path.join(root, 'projected.jsonl'), { force: true })
      fs.rmSync(path.join(root, 'projected.jsonl.cursor'), { force: true })
      const { rows: out, diagnostic } = project(stepLine(type, { content: `body of ${type}` }))
      const kind = stepKind(type)
      expect(diagnostic, type).not.toHaveBeenCalled()
      if (kind === 'silent') expect(out, type).toEqual([])
      else if (kind === 'user')
        expect(
          out.map((r) => r.type),
          type,
        ).toEqual(['user'])
      else if (kind === 'planner')
        expect(
          out.map((r) => r.type),
          type,
        ).toEqual(['assistant'])
      else if (kind === 'compact') {
        expect(out[0], type).toMatchObject({ subtype: 'compact_boundary' })
        // The summary agy continues from: collapsed like Claude's.
        expect(out[1], type).toMatchObject({ type: 'user', isCompactSummary: true, isMeta: true })
      } else if (kind === 'context')
        // Context for the model: in the journal, hidden in the chat like Claude's meta lines.
        expect(out, type).toMatchObject([
          { type: 'user', isMeta: true, message: { content: [{ text: `${type}: body of ${type}` }] } },
        ])
      else if (kind === 'error')
        expect(out[0], type).toMatchObject({ type: 'system', level: 'error', content: `body of ${type}` })
      else {
        // A tool step without a call shows as its own tool card with its result.
        expect(kind, type).toBe('tool')
        expect(out[0].message.content[0], type).toMatchObject({ type: 'tool_use', name: type.toLowerCase() })
        expect(out[1].message.content[0], type).toMatchObject({ type: 'tool_result', content: `body of ${type}` })
      }
      expect(JSON.stringify(out), type).not.toContain('unsupported')
    }
    fs.rmSync(path.join(root, 'projected.jsonl'), { force: true })
    fs.rmSync(path.join(root, 'projected.jsonl.cursor'), { force: true })
    // An unknown type is likeliest a new tool: a visible card marked unsupported.
    // An unknown status may be a new intermediate one: the step waits for a final line.
    const { rows: out, diagnostic } = project(
      stepLine('NEW_GOOGLE_STEP', { content: 'new body' }) + stepLine('VIEW_FILE', { status: 'NEW_STATUS' }),
    )
    expect(out.map((r) => r.message.content[0])).toMatchObject([
      { type: 'tool_use', name: 'unsupported step NEW_GOOGLE_STEP' },
      { type: 'tool_result', content: 'new body' },
    ])
    expect(diagnostic.mock.calls).toEqual([['unknown step type NEW_GOOGLE_STEP'], ['unknown step status NEW_STATUS']])
  })

  it('keeps the unspecified enum sentinel visible instead of treating it as bookkeeping', () => {
    const { rows: out, diagnostic } = project(stepLine('UNSPECIFIED', { content: 'unclassified content' }))
    expect(out.map((r) => r.message.content[0])).toMatchObject([
      { type: 'tool_use', name: 'unsupported step UNSPECIFIED' },
      { type: 'tool_result', content: 'unclassified content' },
    ])
    expect(diagnostic).toHaveBeenCalledWith('unknown step type UNSPECIFIED')
  })

  it('pairs a result only with a call its response made earlier, by step_index', () => {
    const { rows: out } = project(
      stepLine('PLANNER_RESPONSE', { step_index: 5, tool_calls: [{ name: 'view_file', args: {} }] }) +
        // Written late, but a step from before the response: not this call's result.
        stepLine('VIEW_FILE', { step_index: 4, content: 'older' }) +
        stepLine('VIEW_FILE', { step_index: 6, content: 'newer' }),
    )
    const call = out[0].message.content[0]
    expect(out.slice(1).map((r) => r.message.content[0])).toMatchObject([
      { type: 'tool_use', name: 'view_file' },
      { type: 'tool_result', content: 'older' },
      { type: 'tool_result', tool_use_id: call.id, content: 'newer' },
    ])
    expect(out[2].message.content[0].tool_use_id).not.toBe(call.id)
  })

  it('gives each parallel call the result at its own step_index, whatever order the lines come in', () => {
    const { rows: out } = project(
      stepLine('PLANNER_RESPONSE', {
        step_index: 10,
        tool_calls: [
          { name: 'run_command', args: {} },
          { name: 'view_file', args: {} },
          { name: 'grep_search', args: {} },
        ],
      }) +
        // A step for the model between the response and its results.
        stepLine('EPHEMERAL_MESSAGE', { step_index: 11, content: 'note for the model' }) +
        // Each line is written when its step finishes: the file view first.
        stepLine('VIEW_FILE', { step_index: 13, content: 'file body' }) +
        stepLine('GREP_SEARCH', { step_index: 14, content: 'matches' }) +
        stepLine('GENERIC', { step_index: 12, content: 'cmd output' }),
    )
    const [run, view, grep] = out[0].message.content
    const results = Object.fromEntries(
      out
        .flatMap((r) => r.message?.content ?? [])
        .filter((b: any) => b.type === 'tool_result')
        .map((b: any) => [b.tool_use_id, b.content]),
    )
    expect(results).toEqual({ [run.id]: 'cmd output', [view.id]: 'file body', [grep.id]: 'matches' })
  })

  it('counts a cleared or invalid step between a response and its results by its kind', () => {
    const results = (out: any[]) =>
      Object.fromEntries(
        out
          .flatMap((r) => r.message?.content ?? [])
          .filter((b: any) => b.type === 'tool_result')
          .map((b: any) => [b.tool_use_id, b.content]),
      )
    const calls = (index: number, n: number) =>
      stepLine('PLANNER_RESPONSE', {
        step_index: index,
        tool_calls: Array.from({ length: n }, (_, k) => ({ name: `tool_${k}`, args: {} })),
      })
    // A context step, not shown: still a step between the response and its results.
    let { rows: out } = project(
      calls(10, 3) +
        stepLine('EPHEMERAL_MESSAGE', { step_index: 11, status: 'CLEARED', content: 'gone' }) +
        stepLine('GENERIC', { step_index: 12, content: 'a' }) +
        stepLine('VIEW_FILE', { step_index: 13, content: 'b' }) +
        stepLine('GREP_SEARCH', { step_index: 14, content: 'c' }),
    )
    let [a, b, c] = out[0].message.content
    expect(results(out)).toEqual({ [a.id]: 'a', [b.id]: 'b', [c.id]: 'c' })
    expect(JSON.stringify(out)).not.toContain('gone')
    fs.rmSync(path.join(root, 'projected.jsonl'), { force: true })
    fs.rmSync(path.join(root, 'projected.jsonl.cursor'), { force: true })
    // A tool step, not shown: its call is answered with nothing, the next gets the next result.
    ;({ rows: out } = project(
      calls(20, 2) +
        stepLine('VIEW_FILE', { step_index: 21, status: 'INVALID', content: 'gone' }) +
        stepLine('GENERIC', { step_index: 22, content: 'b' }),
    ))
    ;[a, b] = out[0].message.content
    expect(results(out)).toEqual({ [a.id]: 'No result recorded', [b.id]: 'b' })
    expect(JSON.stringify(out)).not.toContain('gone')
  })

  it('names the Bridge tool of both MCP call forms of agy 1.5.20 and nothing else', () => {
    const lazy = (ServerName: string) => ({
      name: 'call_mcp_tool',
      args: { ServerName, ToolName: 'Read', Arguments: { path: 'a' } },
    })
    expect(bridgeToolName(lazy('bridge'), 'bridge')).toBe('Read')
    // In the transcript each argument value is JSON-encoded.
    expect(
      bridgeToolName({ name: 'call_mcp_tool', args: { ServerName: '"bridge"', ToolName: '"Read"' } }, 'bridge'),
    ).toBe('Read')
    expect(bridgeToolName(lazy('other'), 'bridge')).toBeUndefined()
    expect(bridgeToolName({ name: 'mcp_bridge_Read' }, 'bridge')).toBe('Read')
    for (const name of ['mcp__bridge__Read', 'mcp_bridge_', 'mcp_other_Read', 'run_command'])
      expect(bridgeToolName({ name }, 'bridge'), name).toBeUndefined()
  })
})
