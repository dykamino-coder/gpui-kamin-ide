// The console of a clear page takes the colour of the sheet without its ground.
import { afterEach, expect, it, vi } from 'vitest'
import { buildTerminalTheme, unseen } from './terminal-theme'

const tokens = new Map<string, string>()
vi.stubGlobal('document', { documentElement: {} })
vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => tokens.get(name) ?? '' }))

afterEach(() => { tokens.clear() })
it('keeps the colour of both spellings and drops the ground', () => {
  expect(unseen('#0c0c0e')).toBe('rgba(12,12,14,0)')
  expect(unseen('rgba(12,12,14,1)')).toBe('rgba(12,12,14,0)')
  expect(unseen('rgb(252 252 251)')).toBe('rgba(252,252,251,0)')
})

it('is clear only where the program draws the ground', () => {
  tokens.set('--bg-primary', 'rgba(12,12,14,1)')
  expect(buildTerminalTheme().background).toBe('rgba(12,12,14,1)')
  tokens.set('--kamin-page-ground', 'transparent')
  expect(buildTerminalTheme().background).toBe('rgba(12,12,14,0)')
})
