// The effort selector names the real level the chat's turns run with — never
// "Default". An engine that picks its own level without a known default or
// variant shows Auto.
import { expect, it } from 'vitest'
import {
  effortMenuOptions,
  effortShown as shownBy,
  reportedEffortOptions,
  variantEffortOf,
} from '../../composer.js'
import { KNOWN_ENGINES } from '@kamin/bridge-contracts/types'

/** As a chat on the engine its tab names. */
const effortShown = (tab: { engine?: string; effort?: string | null; model?: string } | undefined, picked: string | null | undefined, entry?: Parameters<typeof shownBy>[3]) =>
  shownBy(KNOWN_ENGINES.find((engine) => engine.id === (tab?.engine ?? 'claude'))!, tab, picked, entry)

it('shows the level a ChatGPT chat reports, catalog default when known, and Auto when the engine picks its own', () => {
  expect(effortShown({ engine: 'codex', effort: 'medium' }, 'high').value).toBe('medium')
  expect(effortShown({ engine: 'codex', effort: null }, 'high', { defaultReasoningEffort: 'medium' }).name).toBe(
    'Medium',
  )
  expect(effortShown({ engine: 'codex', effort: null }, 'high').value).toBe('auto')
  expect(effortShown({ engine: 'codex' }, 'high').name).toBe('Auto')
})

it('shows the level of an Antigravity chat from effort or its model variant, and Auto before agy names one', () => {
  const agyEntry = {
    defaultReasoningEffort: null,
    efforts: { low: 'gemini-4-neon-low', medium: 'gemini-4-neon-medium', high: 'gemini-4-neon-high' },
  }
  expect(effortShown({ engine: 'antigravity', effort: 'xhigh' }, 'low').name).toBe('Extra high')
  expect(variantEffortOf('gemini-4-neon-high', agyEntry)).toBe('high')
  expect(effortShown({ engine: 'antigravity', model: 'gemini-4-neon-high', effort: null }, 'low', agyEntry).name).toBe(
    'High',
  )
  expect(effortShown({ engine: 'antigravity', effort: null }, 'low').value).toBe('auto')
})

it('keeps High for a Claude chat without a level: its CLI starts with --effort high', () => {
  expect(effortShown({ engine: 'claude' }, undefined).value).toBe('high')
  expect(effortShown(undefined, 'low').value).toBe('low')
  expect(effortShown({ effort: 'max' }, 'low').value).toBe('max')
})

it('lists the levels advertised by each Codex model and recommends Medium independently of the catalog default', () => {
  expect(reportedEffortOptions(['low', 'medium']).map((option) => option.value)).toEqual(['low', 'medium'])
  expect(reportedEffortOptions(['xhigh', 'max', 'ultra']).map((option) => option.name)).toEqual([
    'Extra high',
    'Max',
    'Ultra',
  ])
  expect(effortShown({ engine: 'codex', effort: 'ultra' }, null).value).toBe('ultra')

  const opts = effortMenuOptions(
    { reasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'high' },
    { reportsEffort: true },
    effortShown({ engine: 'codex', effort: null }, null),
  )
  expect(opts.map((o) => o.value)).toEqual(['auto', 'low', 'medium', 'high'])
  expect(opts.filter((o) => o.recommended).map((o) => o.value)).toEqual(['medium'])
  const limited = effortMenuOptions(
    { reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high' },
    { reportsEffort: true },
    effortShown({ engine: 'codex', effort: 'high' }, null),
  )
  expect(limited.some((o) => o.recommended)).toBe(false)
})
