import { expect, it } from 'vitest'
import { leanEntries } from './jsonl-projection'

const result = (toolUseResult: unknown) => ({
  type: 'user',
  uuid: 'r',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ZETA' }] },
  toolUseResult,
})

it('keeps the scalar facts of an agent result, the model among them, and drops the rest', () => {
  // Shape of a finished Agent call (Claude CLI 2.1.x): the child's model is
  // only here, never in the tool_result text.
  const [lean] = leanEntries([
    result({
      status: 'completed',
      prompt: 'Reply with ZETA',
      agentId: 'a5965bac9c3a08a76',
      agentType: 'general-purpose',
      resolvedModel: 'claude-haiku-5-5',
      content: [{ type: 'text', text: 'ZETA' }],
      totalDurationMs: 1879,
      totalTokens: 812,
      totalToolUseCount: 0,
      usage: { input_tokens: 10 },
    }),
  ]) as Array<Record<string, unknown>>
  expect(lean!.toolUseResult).toEqual({
    status: 'completed',
    agentId: 'a5965bac9c3a08a76',
    agentType: 'general-purpose',
    resolvedModel: 'claude-haiku-5-5',
    totalDurationMs: 1879,
    totalTokens: 812,
    totalToolUseCount: 0,
  })
})

it('drops the result of every other tool whole', () => {
  const [lean] = leanEntries([result({ type: 'text', file: { content: 'x'.repeat(1000) } })]) as Array<
    Record<string, unknown>
  >
  expect(lean).not.toHaveProperty('toolUseResult')
})
