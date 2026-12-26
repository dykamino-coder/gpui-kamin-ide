// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { savedTheme, saveTheme, showSavedTheme } from './page-theme'

const kept = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => { kept.set(key, value) },
  removeItem: (key: string) => { kept.delete(key) },
})
afterEach(() => { kept.clear(); document.documentElement.removeAttribute('data-theme') })

it('shows the chosen theme before anything else of the page is there', () => {
  saveTheme('light')
  showSavedTheme()
  expect(document.documentElement.getAttribute('data-theme')).toBe('light')
})

it('keeps nothing and names no theme while the page follows the system', () => {
  saveTheme('dark')
  saveTheme('system')
  expect(kept.size).toBe(0)
  expect(savedTheme()).toBeUndefined()
  showSavedTheme()
  expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
})
