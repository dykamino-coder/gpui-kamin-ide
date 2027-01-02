// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({
  listeners: new Map<string, (...args: unknown[]) => void>(),
  invoke: vi.fn(),
}))

vi.mock('../../lib/bridge-transport', () => ({
  invShown: host.invoke,
  sub: (key: string, fn: (...args: unknown[]) => void) => host.listeners.set(key, fn),
}))
vi.mock('../../browser/shell/session-actions', () => ({ activateSession: vi.fn() }))
import { enter, f, field, openTab, root, tick, type } from './input-bar.test-support'
import { connectDrafts, DraftNotice } from '../../browser/drafts'
import { retainOwnedDrafts } from '../../lib/draft-owner'
import { inputDraftPort } from '../../lib/input-draft-port'
import { InputBar } from './InputBar'

const notice = () => root.querySelector('.held-send')
const value = (text: string) => ({ text, attachments: [] })
const unmount = () => {
  act(() => render(null, root))
  retainOwnedDrafts([])
}
afterEach(() => {
  unmount()
  sessionStorage.clear()
})
async function open() {
  connectDrafts()
  await act(() =>
    render(
      <>
        <DraftNotice />
        <InputBar />
      </>,
      root,
    ),
  )
  await tick()
}
it.each([true, false])(
  'Enter sends only local typing during a conflict (reload: %s)',
  async (reload) => {
    const id = openTab('choice')
    let state = { revision: 1, value: value('') }
    const updated = vi.fn()
    host.invoke.mockImplementation(async (channel, _tab, base, patch) => {
      if (channel !== 'workspace:draft:update') return state
      const accepted = base === state.revision
      if (accepted) {
        updated(patch)
        state = { revision: base + 1, value: value(patch.text) }
      }
      return { accepted, state }
    })
    await open()
    state = { revision: 2, value: value('A') }
    act(() => {
      field().value = 'B'
      field().dispatchEvent(new Event('input', { bubbles: true }))
      host.listeners.get('workspace:draft:state')!(id, state)
    })
    await tick()
    const choice = 'Use workspace draft'
    expect(root.textContent).toContain(choice)
    await type('B edited')
    expect(inputDraftPort()!.ready(id)).toBe(true)
    if (reload) {
      unmount()
      await open()
    }
    expect(field().value).toBe('B edited')
    expect(root.textContent).toContain(choice)
    act(() => host.listeners.get('bridge:reconnected')!())
    await tick()
    await enter()
    await tick()
    expect(notice()).toBeNull()
    expect(f.sent).toHaveBeenCalledOnce()
    expect(f.sent.mock.calls[0]![2]).toBe('B edited')
    expect(field().value).toBe('')
    expect(root.textContent).toContain(choice)
    expect(updated).not.toHaveBeenCalled()
    act(() => host.listeners.get('bridge:reconnected')!())
    await tick()
    expect(field().value).toBe('')
    expect(root.textContent).toContain(choice)
    unmount()
    await open()
    expect(field().value).toBe('')
    expect(root.textContent).toContain(choice)
    act(() => [...root.querySelectorAll('button')].find((button) => button.textContent === choice)!.click())
    await tick()
    expect(field().value).toBe('A')
    expect(f.sent).toHaveBeenCalledOnce()
  },
)
