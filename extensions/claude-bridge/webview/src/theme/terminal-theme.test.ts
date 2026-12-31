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

it('refreshes ANSI colours, cursor ink and both selections with one computed palette', () => {
  const style = vi.spyOn(globalThis, 'getComputedStyle')
  tokens.set('--term-bg', 'paper')
  tokens.set('--term-fg', 'ink')
  tokens.set('--term-selection', 'selected')
  tokens.set('--term-cursor', 'orange')
  tokens.set('--term-red', 'warning')
  const palette = buildTerminalTheme()
  expect(style).toHaveBeenCalledTimes(1)
  expect(palette).toMatchObject({
    foreground: 'ink', background: 'paper', cursor: 'orange', cursorAccent: 'paper',
    selectionBackground: 'selected', selectionInactiveBackground: 'selected',
    selectionForeground: 'ink', red: 'warning', brightRed: 'warning',
  })
  tokens.set('--term-cursor', 'sea')
  expect(buildTerminalTheme().cursor).toBe('sea')
  expect(palette.cursor).toBe('orange')
  style.mockRestore()
})
