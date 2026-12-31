// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyShellOperation, defaultShellState, type ShellOperation } from '@kamin/bridge-contracts/workspace-shell'

const host = vi.hoisted(() => ({ sent: [] as { operation: unknown; answer: (value: unknown) => void; refuse: (error: Error) => void }[] }))
vi.mock('../../lib/bridge-transport', () => ({
  sub: () => () => {},
  invShown: (_channel: string, operation: unknown) => new Promise((answer, refuse) => { host.sent.push({ operation, answer, refuse }) }),
}))
const bridge = vi.hoisted(() => ({ sendInput: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))
vi.mock('../../lib/page-shown', () => ({ askHost: (ask: () => void) => ask() }))
import { ConsoleKeys } from '../../components/terminal/ConsoleKeys'
import { PanelDock } from './PanelDock'
import { panelKeys } from './panel-keys'
import { shellError, shellState } from './state'

let root: HTMLElement
/** All three panels in one slot, the chat in front. */
const together = () => {
  let state = defaultShellState()
  for (const operation of [{ type: 'move', panel: 'console', slot: 'main' }, { type: 'move', panel: 'agents', slot: 'main' },
    { type: 'activate', panel: 'chat' }] as ShellOperation[]) state = applyShellOperation(state, operation)
  return state
}
const show = (line: boolean) => act(() => render(<PanelDock>{{
  chat: <textarea id="prompt-input" />,
  console: <>{line && <div data-chat-console=""><textarea id="line" /></div>}<ConsoleKeys tabId="a" /></>,
  agents: <p>Agents</p>,
}}</PanelDock>, root))
const tab = (name: string) => [...root.querySelectorAll<HTMLElement>('[role=tab]')].find(it => it.textContent === name)!
/** A press gives the button the focus, as in the browser. */
const press = (name: string, init: MouseEventInit & { pointerType?: string } = { detail: 1 }) => act(() => {
  tab(name).focus()
  const click = new MouseEvent('click', { bubbles: true, ...init })
  if (init.pointerType) Object.defineProperty(click, 'pointerType', { value: init.pointerType })
  tab(name).dispatchEvent(click)
})
// jsdom lets a hidden element take the focus; a browser does not.
const focus = HTMLElement.prototype.focus
beforeEach(() => {
  HTMLElement.prototype.focus = function (options) { if (!this.closest('[hidden]')) focus.call(this, options) }
  root = document.createElement('div')
  document.body.append(root)
  shellState.value = together()
  host.sent.length = 0
  bridge.sendInput.mockClear()
})
afterEach(async () => {
  for (const { answer } of host.sent) answer(shellState.value)
  await act(async () => render(null, root))
  root.remove()
  HTMLElement.prototype.focus = focus
  panelKeys.value = null
  shellError.value = ''
})

it('a click on a panel gives it the keyboard before the host has answered', () => {
  show(true)
  press('KBridge Console')
  expect(host.sent.map(it => it.operation)).toEqual([{ type: 'activate', panel: 'console' }])
  expect(document.activeElement?.id).toBe('line')
  press('KBridge Chat')
  expect(document.activeElement?.id).toBe('prompt-input')
  // The tab that is in front already is chosen again.
  press('KBridge Chat')
  expect(document.activeElement?.id).toBe('prompt-input')
  press('Agents')
  expect(document.activeElement).toBe(tab('Agents'))
})

it('a console without a line has the keyboard, and what is typed goes to its chat', async () => {
  show(false)
  press('KBridge Console')
  const field = document.activeElement as HTMLTextAreaElement
  expect(field.hasAttribute('data-console-keys')).toBe(true)
  const type = async (text: string, event = new InputEvent('input', { bubbles: true })) => {
    field.value += text
    field.dispatchEvent(event)
    // Whoever has put the text there finds it.
    expect(field.value).toBe(text)
    await Promise.resolve()
  }
  await type('h')
  await type('i')
  await type('two\nlines')
  for (const key of ['Backspace', 'Enter', 'ArrowUp']) field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  expect(bridge.sendInput.mock.calls).toEqual([['a', 'h'], ['a', 'i'], ['a', '\x1b[200~two\nlines\x1b[201~'], ['a', '\x7f']])
  expect(field.value).toBe('')
})

it('a press on a console that only shows its history means the console', () => {
  show(false)
  act(() => { shellState.value = applyShellOperation(shellState.value, { type: 'activate', panel: 'console' }) })
  const panel = root.querySelector('[aria-label="KBridge Console"]')!
  const press = () => panel.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  const marks = vi.spyOn(document, 'getSelection').mockReturnValue({ isCollapsed: false } as Selection)
  press()
  expect(document.activeElement).toBe(document.body)
  marks.mockRestore()
  press()
  expect(document.activeElement?.hasAttribute('data-console-keys')).toBe(true)
})

it('whoever chooses with the keyboard stays on the tab until he types a letter', () => {
  show(true)
  press('KBridge Console', { detail: 0 })
  const key = (key: string, more: KeyboardEventInit = {}) =>
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...more }))
  expect(document.activeElement).toBe(tab('KBridge Console'))
  key(' '); key('c', { ctrlKey: true })
  expect(document.activeElement).toBe(tab('KBridge Console'))
  // An arrow goes to the next tab. One that is only passed has shown nothing yet.
  key('ArrowLeft')
  key('x')
  expect(document.activeElement).toBe(tab('KBridge Chat'))
  tab('KBridge Console').focus()
  key('ж')
  expect(document.activeElement?.id).toBe('line')
})

it('a finger does not call the keyboard of the screen', () => {
  show(true)
  press('KBridge Console', { detail: 1, pointerType: 'touch' })
  expect(shellState.value.active.main).toBe('console')
  expect(document.activeElement).toBe(tab('KBridge Console'))
})

it('a layout the host refuses goes back to the one it has', async () => {
  show(true)
  press('KBridge Console')
  const had = applyShellOperation(together(), { type: 'activate', panel: 'console' })
  await act(async () => host.sent[0]!.answer(had))
  press('Agents')
  expect(shellState.value.active.main).toBe('agents')
  await act(async () => host.sent[1]!.refuse(new Error('disk')))
  expect(shellState.value).toEqual(had)
  expect(shellError.value).toContain('could not be saved')
})
