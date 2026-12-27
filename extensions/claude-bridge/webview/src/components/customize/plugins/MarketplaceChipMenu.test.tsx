// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { retainEscapeRouter } from '../../../lib/escape-router'
import { MarketplaceAddButton } from './MarketplaceAddButton'
import { MarketplaceChipMenu } from './MarketplaceChipMenu'

const root = document.createElement('div')
const actions = { onUpdate: vi.fn(), onToggleAutoUpdate: vi.fn(), onSetToken: vi.fn(), onRemove: vi.fn() }
let release: () => void

beforeEach(() => { document.body.append(root); release = retainEscapeRouter() })
afterEach(() => {
  act(() => { render(null, root) })
  release()
  root.remove()
  vi.clearAllMocks()
})

const trigger = () => root.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
const items = () => [...root.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')]
const press = (key: string) => act(() => {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
})
function open(): void {
  trigger().focus()
  act(() => { trigger().click() })
}

it('reaches every action of a catalogue from the keyboard and returns the focus', () => {
  act(() => { render(<MarketplaceChipMenu name="tools" autoUpdate={false} {...actions} />, root) })
  expect(trigger().getAttribute('aria-label')).toBe('Actions for tools')
  open()
  expect(trigger().getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(items()[0])
  press('End')
  expect(document.activeElement).toBe(items()[3])
  press('ArrowDown')
  expect(document.activeElement).toBe(items()[0])
  press('Escape')
  expect(items()).toEqual([])
  expect(document.activeElement).toBe(trigger())

  open()
  act(() => { items()[3]!.click() })
  expect(actions.onRemove).toHaveBeenCalledOnce()
  expect(items()).toEqual([])
  expect(document.activeElement).toBe(trigger())
})

it('switches auto-update in place', () => {
  act(() => { render(<MarketplaceChipMenu name="tools" autoUpdate {...actions} />, root) })
  open()
  const box = root.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!
  expect(box.getAttribute('aria-checked')).toBe('true')
  act(() => { box.click() })
  expect(actions.onToggleAutoUpdate).toHaveBeenCalledWith(false)
  expect(items()).toHaveLength(4)
})

it('closes one menu when the other opens', () => {
  const local = vi.fn()
  act(() => {
    render(<><MarketplaceChipMenu name="tools" autoUpdate {...actions} /><MarketplaceAddButton onGithubOrUrl={vi.fn()} onLocal={local} /></>, root)
  })
  open()
  const add = root.querySelector<HTMLButtonElement>('[aria-label="Add plugin or marketplace"]')!
  act(() => { add.click() })
  expect(trigger().getAttribute('aria-expanded')).toBe('false')
  expect(add.getAttribute('aria-expanded')).toBe('true')
  act(() => { items().at(-1)!.click() })
  expect(local).toHaveBeenCalledOnce()
})
