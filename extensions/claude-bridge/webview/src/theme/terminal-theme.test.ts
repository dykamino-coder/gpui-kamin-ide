// The console stands on the ground of its page.
import { afterEach, expect, it, vi } from 'vitest'
import { buildTerminalTheme } from './terminal-theme'

const tokens = new Map<string, string>()
vi.stubGlobal('document', { documentElement: {} })
vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => tokens.get(name) ?? '' }))

afterEach(() => { tokens.clear() })
it('takes the ground of the program where there is one', () => {
  tokens.set('--bg-primary', 'rgba(29,29,32,1)')
  expect(buildTerminalTheme().background).toBe('rgba(29,29,32,1)')
  tokens.set('--kamin-page-ground', '#0c0c0e')
  expect(buildTerminalTheme().background).toBe('#0c0c0e')
})
