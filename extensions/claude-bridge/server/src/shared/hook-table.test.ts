// The capability table is the single source: every engine has a complete cell
// for every event, and HOOK-CAPABILITIES.md repeats it. Its summary table must
// name the table's mode in each cell, and its details section is the table
// itself, rendered below (run with BRIDGE_WRITE_HOOK_TABLE=1 to rewrite it).
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import {
  BRIDGE_HOOK_EVENTS,
  CLI_HOOK_EVENTS,
  HOOK_ENGINE_LABELS,
  HOOK_EVENTS,
  HOOK_TABLE,
  hookExecutionMode,
  hookSupport,
  type HookEvent,
} from '@kamin/bridge-contracts/hook-events'

const DOC = fileURLToPath(new URL('../core/hooks/HOOK-CAPABILITIES.md', import.meta.url))
const START = '<!-- hook-table:start -->'
const END = '<!-- hook-table:end -->'
const engines = Object.keys(HOOK_TABLE) as AgentEngineId[]

function details(): string {
  const lines: string[] = []
  for (const event of HOOK_EVENTS) {
    lines.push(`### ${event}`, '')
    for (const engine of engines) {
      const cell = hookSupport(engine, event)
      const parts = [
        `Source: ${cell.source}.`,
        `Fields: ${cell.fields}.`,
        `Decides: ${cell.decides}.`,
        `Checked: ${cell.verified}.`,
        ...(cell.limit ? [`Limit: ${cell.limit}.`] : []),
      ]
      lines.push(`- **${HOOK_ENGINE_LABELS[engine]}** — ${cell.mode}. ${parts.join(' ')}`)
    }
    lines.push('')
  }
  return lines.join('\n').trim()
}

const count = (engine: AgentEngineId, mode: string, events: readonly HookEvent[] = CLI_HOOK_EVENTS) =>
  events.filter((event) => hookExecutionMode(engine, event) === mode).length

describe('hook capability table', () => {
  it('has a complete cell for every engine and event', () => {
    for (const engine of engines)
      for (const event of HOOK_EVENTS) {
        const cell = hookSupport(engine, event)
        for (const field of ['source', 'fields', 'decides', 'verified'] as const)
          expect(cell[field].trim(), `${engine}/${event}/${field}`).not.toBe('')
        // Nothing runs: the cell must say why, and must not claim a check.
        if (cell.mode === 'unavailable') {
          expect(cell.limit?.trim(), `${engine}/${event}`).toBeTruthy()
          expect(cell.verified, `${engine}/${event}`).toBe('not applicable')
        }
      }
  })

  it('counts what each engine runs of the 31 CLI events', () => {
    expect(CLI_HOOK_EVENTS).toHaveLength(31)
    expect([count('claude', 'native'), count('claude', 'bridge'), count('claude', 'unavailable')]).toEqual([31, 0, 0])
    expect([count('codex', 'native'), count('codex', 'bridge'), count('codex', 'unavailable')]).toEqual([0, 21, 10])
    expect([
      count('antigravity', 'native'),
      count('antigravity', 'bridge'),
      count('antigravity', 'unavailable'),
    ]).toEqual([7, 14, 10])
    for (const engine of engines) expect(count(engine, 'bridge', BRIDGE_HOOK_EVENTS), engine).toBe(5)
  })

  it('a name outside the table runs nowhere', () => {
    expect(hookExecutionMode('antigravity', 'PostInvocation' as HookEvent)).toBe('unavailable')
    expect(hookExecutionMode('unknown-engine' as AgentEngineId, 'Stop')).toBe('unavailable')
  })

  it('HOOK-CAPABILITIES.md repeats the table', () => {
    const doc = fs.readFileSync(DOC, 'utf8').replaceAll('\r\n', '\n')
    const [before, rest] = doc.split(START)
    const after = rest?.split(END)[1]
    expect(after, 'the details markers').toBeDefined()
    if (process.env.BRIDGE_WRITE_HOOK_TABLE)
      fs.writeFileSync(DOC, `${before}${START}\n\n${details()}\n\n${END}${after}`)
    else expect(rest!.split(END)[0]!.trim()).toBe(details())
    // The summary table: one row per event, each cell opening with the mode.
    for (const event of HOOK_EVENTS) {
      const row = before!.split('\n').find((line) => line.startsWith(`| ${event} `))
      expect(row, `summary row of ${event}`).toBeDefined()
      const cells = row!.split('|').slice(2, 5)
      engines.forEach((engine, i) =>
        expect(cells[i]!.trim().toLowerCase(), `${event}/${engine}`).toMatch(
          new RegExp(`^${hookExecutionMode(engine, event)}\\b`),
        ),
      )
    }
  })
})
