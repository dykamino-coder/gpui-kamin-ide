// @vitest-environment jsdom
//! Возврат к сводке сохраняет выбор, выход из сводки требует явного решения.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
import { SourceOfferDialog } from './SourceOfferDialog'

it('returns to the summary first, then protects the edited selection', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  const close = vi.fn()
  const putOffSource = vi.fn(async () => {})
  vi.stubGlobal('kaminBridge', { onSourceProgress: () => () => {}, putOffSource })
  const button = (name: string) => [...root.querySelectorAll('button')].find(b => b.textContent === name)!
  function escape() {
    act(() => {
      for (const type of ['keydown', 'keyup'])
        document.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', bubbles: true, cancelable: true }))
    })
  }
  try {
    await act(() => render(<SourceOfferDialog fresh onClose={close}
      from={{ id: 'claude', name: 'Claude Code', folder: '~/.claude' }}
      list={{ source: 'claude', unreadable: [], items: [
        { key: 'skill/demo', kind: 'skill', name: 'demo', state: 'new' },
      ] }} />, root))
    act(() => button('Choose items…').click())
    act(() => root.querySelector<HTMLInputElement>('[data-source-item] input')!.click())
    escape()
    expect(button('Choose items…')).toBeDefined()
    escape()
    expect(putOffSource).not.toHaveBeenCalled()
    act(() => button('Keep editing').click())
    expect(close).not.toHaveBeenCalled()
    act(() => button('Choose items…').click())
    expect(root.querySelector<HTMLInputElement>('[data-source-item] input')!.checked).toBe(false)
    escape()
    escape()
    act(() => button('Discard').click())
    expect(putOffSource).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  } finally {
    act(() => render(null, root))
    root.remove()
    vi.unstubAllGlobals()
  }
})
