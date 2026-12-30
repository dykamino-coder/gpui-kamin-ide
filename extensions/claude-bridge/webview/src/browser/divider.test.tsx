// @vitest-environment jsdom
// The gesture must not send a layout update for every movement or for another finger.
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { applyShellOperation, defaultShellState } from '@kamin/bridge-contracts/workspace-shell'
import { bindDivider } from './divider'
import { ShellDivider } from './shell/ShellDivider'
import { shellState, updateShell } from './shell/state'

vi.mock('./shell/state', async () => {
  const { signal } = await import('@preact/signals')
  const { defaultShellState } = await import('@kamin/bridge-contracts/workspace-shell')
  return { shellState: signal(defaultShellState()), updateShell: vi.fn() }
})

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  shellState.value = defaultShellState()
  vi.clearAllMocks()
})
function key(el: Element, key: string) {
  return el.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))
}

function mount(size: 'sidebarWidth' | 'rightWidth' | 'mainRatio') {
  act(() => render(<div class="ws-shell ws-dock">
    <div class="ws-slot-main" /><div class="ws-slot-bottom" />
    <ShellDivider size={size} />
  </div>, root))
  return root.querySelector<HTMLElement>('[role=separator]')!
}

it.each([
  ['sidebarWidth', 'ArrowRight', 'vertical', 290, 200, 600],
  ['rightWidth', 'ArrowLeft', 'vertical', 300, 180, 700],
  ['mainRatio', 'ArrowDown', 'horizontal', 72, 20, 85],
] as const)('resizes %s with the keyboard within the persisted range', (size, arrow, orientation, step, min, max) => {
  const el = mount(size)
  expect(el.tabIndex).toBe(0)
  expect(el.getAttribute('aria-orientation')).toBe(orientation)
  expect(key(el, orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft')).toBe(true)
  for (const [input, value] of [[arrow, step], ['End', max], ['Home', min]] as const) {
    expect(key(el, input)).toBe(false)
    expect(el.getAttribute('aria-valuenow')).toBe(String(value))
    const last = vi.mocked(updateShell).mock.calls.at(-1)![0]
    const saved = applyShellOperation(shellState.value, last)
    expect(saved[size]).toBe(value / (size === 'mainRatio' ? 100 : 1))
  }
  key(el, 'Home')
  expect(updateShell).toHaveBeenCalledTimes(3)
})

function pointer(el: HTMLElement, type: string, y: number, pointerId = 1) {
  const event = new MouseEvent(type, { clientY: y })
  el.dispatchEvent(Object.assign(event, { pointerId }))
}
it('tracks only the flexible height, survives another pointer and commits once on release', () => {
  const el = mount('mainRatio')
  el.setPointerCapture = vi.fn()
  Object.defineProperty(el.parentElement, 'clientHeight', { value: 600 })
  for (const head of el.parentElement!.children) Object.defineProperty(head, 'offsetHeight', { value: head === el ? 2 : 49 })
  pointer(el, 'pointerdown', 401)
  pointer(el, 'pointermove', 411)
  pointer(el, 'pointermove', 1, 2)
  pointer(el, 'pointerup', 1, 2)
  expect(el.getAttribute('aria-valuenow')).toBe('72')
  pointer(el, 'pointermove', 421)
  expect(updateShell).not.toHaveBeenCalled()
  expect(el.parentElement!.style.getPropertyValue('--ws-main-ratio')).toBe('0.74fr')
  pointer(el, 'pointerup', 421)
  pointer(el, 'lostpointercapture', 421)
  expect(updateShell).toHaveBeenCalledExactlyOnceWith({ type: 'resize', mainRatio: .74 })
  pointer(el, 'pointerdown', 421)
  pointer(el, 'pointermove', 350)
  pointer(el, 'pointercancel', 350)
  expect(el.getAttribute('aria-valuenow')).toBe('74')
  expect(updateShell).toHaveBeenCalledTimes(1)
})

it('binds the DOM preview before the shell loads and disposes its keyboard handler', () => {
  const el = document.createElement('div')
  const show = vi.fn()
  const binding = bindDivider(el, { label: 'Preview', edge: 'left', step: 32, show }, { min: 240, max: 640, value: 550 })
  key(el, 'ArrowLeft')
  expect(show).toHaveBeenCalledWith(582)
  binding.sync({ min: 240, max: 420, value: 420 })
  key(el, 'ArrowRight')
  expect(el.getAttribute('aria-valuetext')).toBe('388 px')
  binding.dispose()
  expect(key(el, 'End')).toBe(true)
  expect(show).toHaveBeenCalledTimes(2)
})
