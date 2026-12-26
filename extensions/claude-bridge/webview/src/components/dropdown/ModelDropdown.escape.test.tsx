// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ requestEngineModels() {}, requestCodexModels() {} }) }))
import { ModelDropdown } from './ModelDropdown'

it('A2: physical Escape leaves a submenu, ignores held repeats, then closes the menu', async () => {
  const root = document.createElement('div'); document.body.append(root)
  const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) }) }
  const escape = async (type: 'keydown' | 'keyup', repeat = false) => {
    await act(() => { (document.activeElement ?? document).dispatchEvent(new KeyboardEvent(type, { key: 'Escape', repeat, bubbles: true })) })
    await settle()
  }
  try {
    await act(() => render(<ModelDropdown />, root)); await settle()
    await act(() => root.querySelector<HTMLButtonElement>('button')!.click()); await settle()
    const row = root.querySelector<HTMLElement>('[data-menu-row]')!
    expect(row).not.toBeNull()
    await act(() => row.click()); await settle()
    expect(row.getAttribute('aria-expanded')).toBe('true')
    await escape('keydown')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    await escape('keydown', true)
    expect(root.querySelector('.perm-menu.visible')).not.toBeNull()
    await escape('keyup'); await escape('keydown'); await escape('keyup')
    expect(root.querySelector('.perm-menu.visible')).toBeNull()
  } finally { await act(() => render(null, root)); root.remove() }
})
