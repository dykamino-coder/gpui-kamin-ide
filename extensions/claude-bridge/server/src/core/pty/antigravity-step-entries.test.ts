// Focused unit tests for Antigravity step projection parity (error_code,
// model attribution, tool errors and media blocks).
import { describe, expect, it } from 'vitest'
import { projectStep, type AntigravityEntry, type StepContext } from './antigravity-step-entries'

function runStep(row: Record<string, unknown> & { type: string; status: string }) {
  const written: AntigravityEntry[] = []
  const notes: Array<{ uuid: string; text: string; level: string; interrupted?: boolean }> = []
  let parent: string | null = null
  const ctx: StepContext = {
    nativeId: '00000000-0000-4000-8000-000000000001',
    key: 'step:1',
    index: 1,
    calls: [],
    gaps: [],
    parent: () => parent,
    write(entry, chain = true) {
      written.push(entry)
      if (chain) parent = entry.uuid
    },
    turnNote(uuid, text, level, interrupted) {
      notes.push({ uuid, text, level, interrupted })
    },
    turnStarted() {},
    diagnostic() {},
  }
  projectStep(row, ctx)
  return { written, notes }
}

describe('projectStep chat parity', () => {
  it('shows native generated images once, after the tool receipt and only on success', () => {
    const row = {
      type: 'GENERATE_IMAGE',
      status: 'DONE',
      model: 'fixture',
      media: [{ uri: 'data:image/png;base64,aW1hZ2U=' }],
    }
    const { written } = runStep(row)
    const [call, receipt, answer] = written
    expect(written).toHaveLength(3)
    expect(receipt).toMatchObject({ parentUuid: call!.uuid, message: { content: [{ type: 'tool_result' }] } })
    expect(answer).toMatchObject({
      parentUuid: receipt!.uuid,
      message: { role: 'assistant', model: 'fixture', content: [{ type: 'image' }] },
    })
    expect(JSON.stringify(written).split('aW1hZ2U=')).toHaveLength(2)
    expect(runStep(row).written).toEqual(written)
    expect(runStep({ ...row, status: 'ERROR' }).written).toHaveLength(2)
    expect(runStep({ ...row, type: 'MCP_TOOL' }).written).toHaveLength(2)
  })

  it('names the agent a delivered message came from, and keeps other context steps as service rows', () => {
    const content =
      'The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n<SYSTEM_MESSAGE>\n' +
      '[Message] timestamp=t sender=child-1 priority=HIGH content=First line\nsecond line\n</SYSTEM_MESSAGE>'
    const [peer] = runStep({ type: 'SYSTEM_MESSAGE', status: 'DONE', content }).written
    expect(peer).toMatchObject({
      type: 'user',
      isMeta: true,
      origin: { kind: 'peer', from: 'child-1' },
      message: { content: [{ text: '<agent-message from="child-1">\nFirst line\nsecond line\n</agent-message>' }] },
    })
    const [other] = runStep({ type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'Reminder' }).written
    expect(other).toMatchObject({ isMeta: true, message: { content: [{ text: 'SYSTEM_MESSAGE: Reminder' }] } })
    expect(other).not.toHaveProperty('origin')
  })
  it('surfaces row.error_code on ERROR_MESSAGE and failed tool steps', () => {
    const errStep = runStep({
      type: 'ERROR_MESSAGE',
      status: 'ERROR',
      error: 'Model quota exhausted',
      error_code: 'RESOURCE_EXHAUSTED',
    })
    expect(errStep.notes).toHaveLength(1)
    expect(errStep.notes[0]!.text).toBe('Model quota exhausted (RESOURCE_EXHAUSTED)')

    const codeOnly = runStep({
      type: 'ERROR_MESSAGE',
      status: 'ERROR',
      error_code: 'RATE_LIMIT',
    })
    expect(codeOnly.notes[0]!.text).toBe('RATE_LIMIT')
  })

  it('attaches model onto planner assistant message and sets is_error on failed tools', () => {
    const planner = runStep({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      model: 'gemini-3-pro',
      content: 'Done.',
    })
    expect(planner.written[0]?.message?.model).toBe('gemini-3-pro')

    const failedTool = runStep({
      type: 'RUN_COMMAND',
      status: 'ERROR',
      error: 'command failed',
      error_code: 'EXIT_NONZERO',
      exit_code: 2,
    })
    const resultEntry = failedTool.written.find((e) => e.type === 'user')
    const block = (resultEntry?.message?.content as Array<{ is_error?: boolean; content?: string }>)?.[0]
    expect(block?.is_error).toBe(true)
    expect(block?.content).toContain('command failed (EXIT_NONZERO)')
    expect(block?.content).toContain('Exit code: 2')
  })

  it('normalizes eager mcp_bridge_* and on-demand call_mcp_tool calls server-side to canonical mcp__<server>__<tool>', () => {
    const planner = runStep({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [
        { name: 'mcp_bridge_Edit', args: { file_path: '"/a.ts"' } },
        { name: 'mcp_bridge_interactive_AskUserQuestion', args: { questions: '[]' } },
        {
          name: 'call_mcp_tool',
          args: {
            ServerName: '"bridge"',
            ToolName: '"TaskCreate"',
            Arguments: '{"subject":"Ship fix","description":"Verify panels"}',
          },
        },
        {
          name: 'call_mcp_tool',
          args: {
            ServerName: '"bridge"',
            ToolName: '"ShowWidget"',
            Arguments: '{"html":"<p>ok</p>","title":"Chart"}',
          },
        },
        { name: 'run_command', args: { CommandLine: '"echo hi"' } },
      ],
    })
    const blocks =
      (planner.written[0]?.message?.content as Array<{ type: string; name?: string; input?: unknown }>) ?? []
    expect(blocks.map((b) => ({ name: b.name, input: b.input }))).toEqual([
      { name: 'mcp__bridge__Edit', input: { file_path: '/a.ts' } },
      { name: 'mcp__bridge_interactive__AskUserQuestion', input: { questions: [] } },
      { name: 'mcp__bridge__TaskCreate', input: { subject: 'Ship fix', description: 'Verify panels' } },
      { name: 'mcp__bridge__ShowWidget', input: { html: '<p>ok</p>', title: 'Chart' } },
      { name: 'run_command', input: { CommandLine: 'echo hi' } },
    ])
  })

  it('shows each subagent of an invoke_subagent call as the shared Agent card and settles every card', () => {
    const written: AntigravityEntry[] = []
    const ctx = (key: string, index: number): StepContext => ({
      nativeId: '00000000-0000-4000-8000-000000000001',
      key,
      index,
      calls,
      gaps,
      parent: () => null,
      write: (entry) => written.push(entry),
      turnNote() {},
      turnStarted() {},
      diagnostic() {},
    })
    const calls: StepContext['calls'] = []
    const gaps: number[] = []
    const subagents = [
      { TypeName: 'reviewer', Role: 'Code Reviewer', Prompt: 'Review a.ts' },
      { TypeName: 'researcher', Role: 'Codebase Researcher', Prompt: 'Find callers' },
    ]
    projectStep(
      {
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: [{ name: 'invoke_subagent', args: { Subagents: JSON.stringify(subagents) } }],
      },
      ctx('step:1', 1),
    )
    projectStep({ type: 'INVOKE_SUBAGENT', status: 'DONE', content: 'Both reports' }, ctx('step:2', 2))
    const uses = written.flatMap((e) =>
      ((e.message?.content ?? []) as Array<{ type: string; id?: string; name?: string; input?: unknown }>).filter(
        (b) => b.type === 'tool_use',
      ),
    )
    expect(uses.map((b) => ({ name: b.name, input: b.input }))).toEqual([
      {
        name: 'Agent',
        input: { description: 'Code Reviewer', subagent_type: 'reviewer', prompt: 'Review a.ts' },
      },
      {
        name: 'Agent',
        input: { description: 'Codebase Researcher', subagent_type: 'researcher', prompt: 'Find callers' },
      },
    ])
    expect(new Set(uses.map((b) => b.id)).size).toBe(2)
    const results = written.flatMap((e) =>
      ((e.message?.content ?? []) as Array<{ type: string; tool_use_id?: string; content?: unknown }>).filter(
        (b) => b.type === 'tool_result',
      ),
    )
    expect(results.map((b) => [b.tool_use_id, b.content])).toEqual(uses.map((b) => [b.id, 'Both reports']))
    expect(calls).toEqual([])

    // A call that never gets its step closes every one of its cards.
    written.splice(0)
    projectStep(
      {
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: [{ name: 'invoke_subagent', args: { Subagents: JSON.stringify(subagents) } }],
      },
      ctx('step:3', 3),
    )
    projectStep({ type: 'USER_INPUT', status: 'DONE', content: 'next' }, ctx('step:4', 4))
    const open = written.flatMap((e) =>
      ((e.message?.content ?? []) as Array<{ type: string; id?: string }>).filter((b) => b.type === 'tool_use'),
    )
    const closed = written.flatMap((e) =>
      ((e.message?.content ?? []) as Array<{ type: string; tool_use_id?: string }>).filter(
        (b) => b.type === 'tool_result',
      ),
    )
    expect(closed.map((b) => b.tool_use_id)).toEqual(open.map((b) => b.id))
  })
})
