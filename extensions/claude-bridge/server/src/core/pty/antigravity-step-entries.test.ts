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
})
