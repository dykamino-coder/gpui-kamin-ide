// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { ActionItem, ActionMenu } from './ActionMenu'
import { MenuKeys } from './MenuKeys'

const root = document.createElement('div')
let input: HTMLTextAreaElement
const onExpand = vi.fn()

function menu(open: boolean): void {
  act(() =>
    render(
      <MenuKeys open={open} onExpand={onExpand}>
        {['a', 'b', 'c'].map(id => (
          <>
            <div data-menu-row={id} tabIndex={-1}>{id}</div>
            <div role="menu" hidden>
              <div data-menu-item tabIndex={-1}>{`${id}1`}</div>
              <div data-menu-item tabIndex={-1}>{`${id}2`}</div>
              <div data-menu-item tabIndex={-1}>{`${id}3`}</div>
            </div>
          </>
        ))}
      </MenuKeys>,
      root,
    ),
  )
}

const key = (k: string, shiftKey = false) => {
  const event = new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true })
  document.activeElement!.dispatchEvent(event)
  return event
}
const focused = () => document.activeElement?.textContent

describe('menu keyboard', () => {
  beforeEach(() => {
    document.body.append(root)
    input = document.createElement('textarea')
    input.id = 'prompt-input'
    document.body.append(input)
  })
  afterEach(() => {
    act(() => render(null, root))
    input.remove()
    root.remove()
    onExpand.mockClear()
  })

  it('skips unavailable items and leaves native activation to action buttons', () => {
    const pick = vi.fn()
    input.focus()
    act(() => render(
      <ActionMenu label="Actions">
        <button disabled data-menu-item>Unavailable</button>
        <ActionItem onPick={pick} icon="fas fa-folder">Open</ActionItem>
        <div tabIndex={-1} aria-disabled="true" data-menu-item>Waiting</div>
        <ActionItem onPick={pick} icon="fas fa-sync" checked>Update</ActionItem>
      </ActionMenu>, root,
    ))
    expect(focused()).toBe('Open')
    expect(key('ArrowDown').defaultPrevented).toBe(true)
    expect(focused()).toBe('Update')
    expect(key('Enter').defaultPrevented).toBe(false)
    expect(key(' ').defaultPrevented).toBe(false)
    expect(pick).not.toHaveBeenCalled()
    act(() => render(null, root))
    expect(document.activeElement).toBe(input)
  })

  it('keeps Tab inside the open menu and moves with Home / End', () => {
    menu(true)
    expect(focused()).toBe('a')
    expect(key('Tab').defaultPrevented).toBe(true)
    expect(focused()).toBe('b')
    key('Tab', true)
    expect(focused()).toBe('a')
    key('End')
    expect(focused()).toBe('c')
    key('Home')
    expect(focused()).toBe('a')
    // Inside a submenu the same keys stay among its items.
    ;(root.querySelectorAll<HTMLElement>('[data-menu-item]')[1]!).focus()
    key('End')
    expect(focused()).toBe('a3')
    key('Tab')
    expect(focused()).toBe('a1')
    key('Home')
    expect(focused()).toBe('a1')
  })

  it('gives the focus back to the chat input when the menu closes', () => {
    input.focus()
    menu(true)
    expect(focused()).toBe('a')
    menu(false)
    expect(document.activeElement).toBe(input)
  })

  it('falls back to the chat input when nothing was focused before, and keeps a focus taken elsewhere', () => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    menu(true)
    menu(false)
    expect(document.activeElement).toBe(input)
    const other = document.createElement('button')
    document.body.append(other)
    menu(true)
    other.focus()
    menu(false)
    expect(document.activeElement).toBe(other)
    other.remove()
  })
})
