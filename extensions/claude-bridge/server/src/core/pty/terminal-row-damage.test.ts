import { expect, it } from 'vitest'
import { TerminalRowDamage } from './terminal-row-damage'
import { TerminalInputScreen } from './terminal-input-screen'
import { claudeInputGrammar } from './claude-input-grammar'
import { runtimeCounterValues } from '../utils/runtime-counters'

it('moves damage by coordinate and discards rows outside the current viewport', () => {
  let origin = 0
  const rows = new TerminalRowDamage(
    () => origin,
    () => 80,
  )
  rows.add(0).add(79)
  origin = 50
  rows.add(79)
  expect([...rows]).toEqual([29, 79])
  rows.clear()
  expect([...rows]).toEqual([])
})

it('counts terminal models and releases each model exactly once', () => {
  const before = runtimeCounterValues().terminalModels ?? 0
  const screen = new TerminalInputScreen(claudeInputGrammar)
  expect(runtimeCounterValues().terminalModels).toBe(before + 1)
  screen.dispose()
  screen.dispose()
  expect(runtimeCounterValues().terminalModels).toBe(before)
})
