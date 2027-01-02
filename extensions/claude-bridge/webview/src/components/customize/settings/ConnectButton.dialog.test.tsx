// @vitest-environment jsdom
//! Запоздавшая подсказка и повтор Enter не должны менять запрос создания токена.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
import { ConnectButton } from './ConnectButton'

it('preserves a typed name across a late suggestion and submits once on Enter plus click', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  let suggest!: (name: string) => void
  const machine = new Promise<string>(resolve => { suggest = resolve })
  const serverFetch = vi.fn()
    .mockResolvedValueOnce({ ok: true, data: [] })
    .mockResolvedValueOnce({ ok: false, status: 409, error: 'conflict' })
  vi.stubGlobal('kaminBridge', { getMachineId: () => machine, serverFetch })
  try {
    const button = (name: string) => [...root.querySelectorAll('button')].find(b => b.textContent === name)!
    act(() => render(<ConnectButton serverUrl="wss://example.test" token="" onTokenChange={vi.fn()}
      whisperUrl="" whisperModel="" whisperToken="" />, root))
    act(() => button('Create token').click())
    const input = root.querySelector('input')!
    act(() => { input.value = 'draft'; input.dispatchEvent(new Event('input')) })
    await act(async () => { suggest('suggestion'); await machine })
    expect(input.value).toBe('draft')
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      button('Create').click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(serverFetch).toHaveBeenCalledTimes(2)
    expect(serverFetch.mock.calls[1][2]).toEqual({ method: 'POST', body: JSON.stringify({ name: 'draft' }) })
    expect(root.querySelector('[role=alert]')?.textContent).toBe('conflict')
    expect(input.value).toBe('draft')
  } finally {
    act(() => render(null, root))
    root.remove()
    vi.unstubAllGlobals()
  }
})
