// @vitest-environment jsdom
// The host's tabs paint above even the highest CSS layer.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { SlashAutocomplete } from './SlashAutocomplete'

it.each(['ordinary', 'Zen'])('%s: reserves the header and the input, accounts for notices and reopens at the first command', (layout) => {
  const column = document.createElement('div')
  const header = document.createElement('div')
  header.className = 'chat-header'
  const bar = document.createElement('div')
  bar.className = 'input-bar'
  const input = document.createElement('div')
  input.className = 'input-wrapper'
  const root = document.createElement('div')
  column.setAttribute('data-chat-column', '')
  column.append(header)
  if (layout === 'Zen') {
    const body = document.createElement('div')
    const controls = document.createElement('div')
    controls.style.display = 'contents'
    column.append(body)
    body.append(controls)
    controls.append(bar)
  } else column.append(bar)
  bar.append(input, root)
  column.getBoundingClientRect = () => new DOMRect(0, 0, 661, 380)
  header.getBoundingClientRect = () => new DOMRect(0, 0, 661, 56)
  bar.getBoundingClientRect = () => new DOMRect(0, 203, 661, 177)
  input.getBoundingClientRect = () => new DOMRect(0, 231, 661, 100)
  function show(visible: boolean) {
    act(() => render(<SlashAutocomplete visible={visible} query="/" matches={[]} selectedIndex={0}
      onSelect={() => {}} onHover={() => {}} />, root))
  }
  try {
    show(true)
    const menu = root.querySelector<HTMLElement>('.slash-autocomplete')!
    expect(menu.style.getPropertyValue('--chat-popup-room')).toBe('175px')
    expect(menu.style.bottom).toBe('149px')
    input.getBoundingClientRect = () => new DOMRect(0, 211, 661, 120)
    window.dispatchEvent(new Event('resize'))
    expect(menu.style.getPropertyValue('--chat-popup-room')).toBe('155px')
    menu.scrollTop = 120
    show(false)
    show(true)
    expect(menu.scrollTop).toBe(0)
  } finally { act(() => render(null, root)) }
})
