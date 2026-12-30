// New colours follow the active theme. Existing explicit user choices are data.
import { expect, it } from 'vitest'
import { getAgentColor, PALETTE_TOKENS, resolvePinnedColor } from './agent-color'
import { readFileSync } from 'node:fs'

const css = (file: string) => readFileSync(new URL('../theme/' + file, import.meta.url), 'utf8')
const tokens = css('variables.css')

it('resolves the whole agent palette in both themes without fixed fallback colours', () => {
  for (const palette of [css('dark-theme.css'), css('light-theme.css')]) {
    for (const name of PALETTE_TOKENS) expect(tokens + palette).toContain(name + ':')
  }
  expect(getAgentColor('  ')).toBeNull()
  const colors = PALETTE_TOKENS.map((_, i) => getAgentColor(String.fromCharCode(65 + i)))
  expect(new Set(colors)).toEqual(new Set(PALETTE_TOKENS.map(name => 'var(' + name + ')')))
  expect(resolvePinnedColor('--accent-orange')).toBe('var(--accent-orange)')
  expect(resolvePinnedColor('#987654')).toBe('#987654')
})
