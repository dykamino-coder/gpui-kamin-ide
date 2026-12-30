// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { DisconnectButton } from './DisconnectButton'

const root = document.createElement('div')

afterEach(() => {
  act(() => render(null, root))
})

describe('DisconnectButton', () => {
  it('renders the inline codicon debug-disconnect SVG with currentColor and preserves tooltip/click', () => {
    const onClick = vi.fn()
    act(() => render(<DisconnectButton onClick={onClick} />, root))

    const btn = root.querySelector('button')!
    expect(btn.classList.contains('header-btn')).toBe(true)
    expect(btn.getAttribute('data-tooltip')).toBe('Disconnect session')
    expect(btn.getAttribute('aria-label')).toBe('Disconnect session')
    expect(btn.querySelector('i.fa-link-slash')).toBeNull()

    const svg = btn.querySelector('svg')!
    expect(svg).not.toBeNull()
    expect(svg.getAttribute('data-icon')).toBe('debug-disconnect')
    expect(svg.getAttribute('fill')).toBe('currentColor')
    expect(svg.getAttribute('width')).toBe('1em')
    expect(svg.getAttribute('height')).toBe('1em')
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    const path = svg.querySelector('path')!
    expect(path.getAttribute('d')).toBeTruthy()

    act(() => btn.click())
    expect(onClick).toHaveBeenCalledOnce()
  })
})
