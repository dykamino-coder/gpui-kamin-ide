// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { groupChatSegment } from './prepare-jsonl-entries'
import { foldTurnSteps, isTurnSteps } from './turn-steps'
import { JsonlEntry } from './JsonlEntry'
import { isTurnStepsOpen, toggleTurnSteps } from '../../signals/turn-steps'

const row = (type: string, uuid: string, content: unknown, extra = {}): JsonlEntryData => ({
  type, uuid, timestamp: new Date(1760000000000 + Number(uuid.slice(-1) || 0) * 1000).toISOString(),
  message: { role: type, content }, ...extra,
} as JsonlEntryData)

it.each(['claude', 'codex', 'antigravity'])('%s folds service deliveries without starting human turns or reordering them', engine => {
  const source = [
    row('user', 'human0', 'Please inspect'),
    row('assistant', 'call1', [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }]),
    row('user', 'task2', 'MCP task abc123 (user-tools/PowerShell) failed.'),
    row('user', 'peer3', '<teammate-message teammate_id="helper">Report ready</teammate-message>'),
    row('system', 'hook4', 'Hook complete', { subtype: 'hook_response', content: 'Hook complete' }),
    row('assistant', 'call5', [{ type: 'tool_use', id: 't2', name: 'Read', input: {} }]),
    row('assistant', 'speech6', [{ type: 'text', text: 'Here is my progress.' }]),
    row('user', 'task7', 'MCP task def456 (user-tools/PowerShell) completed.'),
  ].map(entry => ({ ...entry, engine }))
  const result = foldTurnSteps(groupChatSegment(source), { working: false })
  expect(result.rows.filter(entry => !isTurnSteps(entry)).map(entry => entry.uuid)).toEqual(['human0', 'speech6'])
  const inline = foldTurnSteps(groupChatSegment(source), { working: false, showSystemLines: true })
  expect(inline.rows.filter(entry => !isTurnSteps(entry)).map(entry => entry.uuid)).toEqual(['human0', 'hook4', 'speech6'])
  const folds = result.rows.filter(isTurnSteps)
  const originals = folds.flatMap(fold => fold._stepEntries.flatMap(entry => entry._groupEntries ?? [entry]))
  expect(originals.map(entry => entry.uuid)).toEqual(['call1', 'task2', 'peer3', 'hook4', 'call5', 'task7'])
  expect(folds[0]!._turnSteps).toMatchObject({ taskFailed: 1, teammateReports: 1 })
  const root = document.createElement('div')
  if (isTurnStepsOpen(String(folds[0]!.uuid))) toggleTurnSteps(String(folds[0]!.uuid))
  act(() => render(<JsonlEntry entry={folds[0]!} />, root))
  expect(root.textContent).toContain('1 teammate report')
  expect(root.querySelector('.turn-steps-failed')?.textContent).toContain('1 task failed')
  expect(root.querySelector('.user-message')).toBeNull()
  act(() => root.querySelector<HTMLButtonElement>('.turn-steps-summary')!.click())
  expect(root.textContent).toContain('Report ready')
  expect(root.textContent).toContain('Hook complete')
  expect(root.querySelector('.user-message')).toBeNull()
  act(() => render(null, root))
})
