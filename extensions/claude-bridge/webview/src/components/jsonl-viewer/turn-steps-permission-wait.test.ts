import { describe, expect, it } from 'vitest'
import type { CardWaits } from '../../signals/card-waits'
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
    expect(worked([prompt(0), call('b', 2, 'mcp__user-tools__Bash', 290, 285_000), say(293)])).toBe(6000)
  })

  it('two calls whose cards were open at the same time count the wait once', () => {
    const rows = [prompt(0), call('a', 2, 'mcp__user-tools__Bash', 100, 95_000), call('b', 2, 'mcp__user-tools__Write', 101, 97_000), say(103)]
    expect(worked(rows)).toBe(4000)
  })

  it('a wait inside a question the person answered is not counted twice', () => {
    const rows = [prompt(0), call('r', 1, 'mcp__user-tools__Read', 2), call('q', 2, 'mcp__user-tools__AskUserQuestion', 202, 100_000), say(204)]
    expect(worked(rows)).toBe(3000)
  })

  it.each(['codex', 'antigravity'])('%s: the waits its rows carry, whichever row they are on', (engine) => {
    // Both engines write the call and its result once the call has ended.
    const bash = call('b', 100, 'mcp__bridge__Bash', 100)
    bash._groupEntries![0]!.userWaits = [[Date.parse(at(3)), Date.parse(at(93))]]
    const rows = [prompt(0), { ...say(2), uuid: 'first', engine }, bash, { ...say(105), engine }]
    expect(worked(rows)).toBe(13_000)
  })

  const running = (rows: JsonlEntryData[], now: number, cards: CardWaits) => {
    const steps = foldTurnSteps(rows, { working: true, cards }).rows.filter(isTurnSteps).at(-1) as TurnStepsEntry
    return workedMs(steps._turnSteps, Date.parse(at(now)))
  }
  const ms = (s: number) => Date.parse(at(s))
  const thinking = (s: number): JsonlEntryData => ({
    type: 'assistant', uuid: `t${s}`, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm' }] },
  })

  it('stands still while a card is open, though no row of the call exists yet', () => {
    const rows = [prompt(0), thinking(2), thinking(4)]
    expect(running(rows, 2000, { since: ms(6), spans: [] })).toBe(4000)
    // Another call finished behind the open card, and its own card is closed.
    expect(running([...rows, call('r', 5, 'Read', 30)], 2000, { since: ms(6), spans: [[ms(5), ms(20)]] })).toBe(3000)
  })

  it('goes on after the answer without the wait, before the result of the call is there', () => {
    const rows = [prompt(0), thinking(2), thinking(4)]
    expect(running(rows, 2010, { spans: [[ms(6), ms(2000)]] })).toBe(14_000)
  })

  it('counts a wait this page saw and the transcript recorded once', () => {
    const rows = [prompt(0), call('b', 2, 'mcp__user-tools__Bash', 290, 285_000), say(293)]
    const steps = foldTurnSteps(rows, { working: false, cards: { spans: [[ms(3), ms(287)]] } }).rows.find(isTurnSteps) as TurnStepsEntry
    expect(workedMs(steps._turnSteps, ms(3000))).toBe(6000)
  })

  it('a result without a recorded wait is all work', () => {
    expect(worked([prompt(0), call('b', 2, 'mcp__user-tools__Bash', 20), say(21)])).toBe(19_000)
  })
})
