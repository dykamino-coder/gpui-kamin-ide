import { describe, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { foldTurnSteps, isTurnSteps, workedMs, type TurnStepsEntry } from './turn-steps'

// A tool that waited for the person's permission did not work meanwhile
// (stand 11.12, Manual: "echo" waited 4 min 50 s on its card and the turn
// read "worked 4 min 53 s"). Bridge's tool result carries the wait in its
// MCP `_meta`, which the CLI keeps on the result row (`mcpMeta`).

const at = (s: number): string => new Date(Date.UTC(2026, 11, 11, 12, 0, s)).toISOString()
const prompt = (s: number): JsonlEntryData => ({
  type: 'user', uuid: 'p', timestamp: at(s), message: { role: 'user', content: 'do it' },
})
const call = (id: string, s: number, name: string, resultAt: number, waitMs?: number): JsonlEntryData => {
  const use: JsonlEntryData = {
    type: 'assistant', uuid: `${id}-call`, timestamp: at(s),
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${id}`, name, input: {} }] },
  }
  const result: JsonlEntryData = {
    type: 'user', uuid: `${id}-result`, timestamp: at(resultAt),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: 'ok' }] },
    ...(waitMs === undefined ? {} : { mcpMeta: { _meta: { 'bridge/userWaitMs': waitMs } } }),
  }
  return { type: 'tool_group', uuid: `tool-group-${id}`, timestamp: at(s), _groupEntries: [use, result] }
}
const say = (s: number): JsonlEntryData => ({
  type: 'assistant', uuid: 'ans', timestamp: at(s), message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
})
const worked = (rows: JsonlEntryData[]): number | undefined => {
  const steps = foldTurnSteps(rows, { working: false }).rows.find(isTurnSteps) as TurnStepsEntry
  return workedMs(steps._turnSteps, Date.parse(at(3000)))
}

describe('worked time leaves out the wait for a permission', () => {
  it('a shell call that waited 4 min 45 s on its card', () => {
    expect(worked([prompt(0), call('b', 2, 'mcp__user-tools__Bash', 290, 285_000), say(293)])).toBe(8000)
  })

  it('two calls whose cards were open at the same time count the wait once', () => {
    const rows = [prompt(0), call('a', 2, 'mcp__user-tools__Bash', 100, 95_000), call('b', 2, 'mcp__user-tools__Write', 101, 97_000), say(103)]
    expect(worked(rows)).toBe(6000)
  })

  it('a wait inside a question the person answered is not counted twice', () => {
    const rows = [prompt(0), call('r', 1, 'mcp__user-tools__Read', 2), call('q', 2, 'mcp__user-tools__AskUserQuestion', 202, 100_000), say(204)]
    expect(worked(rows)).toBe(4000)
  })

  it('a result without a recorded wait is all work', () => {
    expect(worked([prompt(0), call('b', 2, 'mcp__user-tools__Bash', 20), say(21)])).toBe(21_000)
  })
})
