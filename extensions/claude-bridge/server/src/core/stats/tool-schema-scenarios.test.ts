// The A/B harness on synthetic journals in the projected Bridge format, one
// per engine and mode: lazy chats pay a discovery step, eager ones a larger
// first request.
import { describe, expect, it } from 'vitest'
import { isDiscovery, scenarioMetrics } from '../../../bench/tool-schema-transcript'
import { scenarioTable } from '../../../bench/tool-schema-scenarios'
import { pricingOf } from '../dashboard/controllers/engine-spend'

const at = (s: number) => new Date(Date.UTC(2026, 11, 19, 10, 0, s)).toISOString()
const prompt = (s: number) => ({ type: 'user', timestamp: at(s), message: { role: 'user', content: 'Read a.txt' } })
const tools = (s: number, ...calls: Array<[string, Record<string, unknown>]>) => ({
  type: 'assistant',
  timestamp: at(s),
  message: { content: calls.map(([name, input]) => ({ type: 'tool_use', name, input })) },
})
const claudeUsage = (s: number, id: string, input: number, cacheRead: number) => ({
  type: 'assistant',
  timestamp: at(s),
  message: {
    id,
    model: 'claude-opus-5-5',
    usage: { input_tokens: input, cache_read_input_tokens: cacheRead, output_tokens: 10 },
    content: [{ type: 'text', text: 'ok' }],
  },
})

describe('tool schema A/B harness', () => {
  it('reads a lazy Claude chat: one ToolSearch, then the tool', () => {
    const metrics = scenarioMetrics(
      [
        prompt(0),
        claudeUsage(2, 'm1', 400, 3000),
        tools(2, ['ToolSearch', { query: 'select:Read' }]),
        tools(5, ['mcp__bridge__Read', { file_path: '/w/a.txt' }]),
        claudeUsage(8, 'm2', 50, 4000),
      ],
      pricingOf,
    )
    expect(metrics).toMatchObject({
      firstRequestTokens: 3400,
      discoveries: 1,
      toolCalls: ['ToolSearch', 'mcp__bridge__Read'],
      firstToolMs: 5000,
      turnMs: 8000,
    })
    expect(metrics.costUsd).toBeGreaterThan(0)
  })

  it('counts Codex tool_search and Antigravity schema-file reads as discovery steps', () => {
    expect(isDiscovery('tool_search', { query: 'lsp' })).toBe(true)
    expect(isDiscovery('read_file', { AbsolutePath: '/app/mcp/bridge/LspHover.json' })).toBe(true)
    expect(isDiscovery('read_file', { AbsolutePath: 'C:\\app\\mcp\\bridge\\Read.json' })).toBe(true)
    expect(isDiscovery('Read', { file_path: '/w/notes.json' })).toBe(false)
    const codex = scenarioMetrics(
      [
        prompt(0),
        { type: 'system', subtype: 'api_usage', timestamp: at(1), model: 'gpt-6-luna', usage: { input_tokens: 900 } },
        tools(1, ['tool_search', { query: 'Read' }]),
        tools(3, ['mcp__bridge__Read', { file_path: '/w/a.txt' }]),
      ],
      pricingOf,
    )
    expect(codex).toMatchObject({ firstRequestTokens: 900, discoveries: 1, firstToolMs: 3000, turnMs: 3000 })
  })

  it('ignores what came before the first prompt and prints medians per scenario and mode', () => {
    const lazy = [1, 2, 3].map((n) =>
      scenarioMetrics(
        [
          tools(0, ['ToolSearch', {}]),
          prompt(1),
          claudeUsage(2, `l${n}`, 400, 3000),
          tools(2, ['ToolSearch', {}]),
          tools(2 + n, ['Read', {}]),
        ],
        pricingOf,
      ),
    )
    const eager = [scenarioMetrics([prompt(0), claudeUsage(1, 'e', 400, 9000), tools(1, ['Read', {}])], pricingOf)]
    expect(lazy.map((m) => m.discoveries)).toEqual([1, 1, 1])
    const table = scenarioTable(
      new Map([
        ['common-tool|lazy', lazy],
        ['common-tool|eager', eager],
      ]),
    )
    expect(table.split('\n')).toEqual([
      '| Scenario | Mode | Runs | First request tokens | Discovery steps | First tool s | Turn s | Cost USD |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
      `| common-tool | eager | 1 | 9400 | 0 | 1.0 | 1.0 | ${eager[0]!.costUsd.toFixed(4)} |`,
      `| common-tool | lazy | 3 | 3400 | 1 | 3.0 | 3.0 | ${lazy[0]!.costUsd.toFixed(4)} |`,
    ])
  })
})
