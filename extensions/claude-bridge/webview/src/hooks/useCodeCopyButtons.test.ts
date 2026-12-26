import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ cleanups: [] as (() => void)[], copy: vi.fn(), toast: vi.fn() }))
vi.mock('preact/hooks', () => ({ useEffect: (fn: () => (() => void)) => f.cleanups.push(fn()) }))
vi.mock('../lib/clipboard', () => ({ writeClipboardText: f.copy }))
vi.mock('../signals/toasts', () => ({ showToast: f.toast }))
import { useCodeCopyButtons } from './useCodeCopyButtons'

let doc: EventTarget
const classes = new Set<string>()
const icon = { className: '' }
const code = { innerText: 'npm test' }
const button = {
  closest: (selector: string) => selector === '.hljs-copy-btn' ? button : { querySelector: () => code },
  querySelector: () => icon,
  classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) },
}
async function click(target: object): Promise<Event> {
  const event = new Event('click', { cancelable: true })
  Object.defineProperty(event, 'target', { value: target })
  doc.dispatchEvent(event)
  await vi.advanceTimersByTimeAsync(0)
  return event
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  f.copy.mockResolvedValue(undefined)
  icon.className = 'fas fa-copy'
  classes.clear()
  vi.stubGlobal('document', doc = new EventTarget())
  useCodeCopyButtons()
})
afterEach(() => { f.cleanups.splice(0).forEach(fn => fn()); vi.useRealTimers(); vi.unstubAllGlobals() })

it('copies the code of its block and shows it for a moment', async () => {
  expect((await click(button)).defaultPrevented).toBe(true)
  expect(f.copy).toHaveBeenCalledExactlyOnceWith('npm test')
  expect([icon.className, classes.has('copied')]).toEqual(['fas fa-check', true])
  await vi.advanceTimersByTimeAsync(1200)
  expect([icon.className, classes.has('copied')]).toEqual(['fas fa-copy', false])
})

it('gets its own icon back after a second click on the check', async () => {
  await click(button)
  await vi.advanceTimersByTimeAsync(800)
  await click(button)
  await vi.advanceTimersByTimeAsync(800)
  expect(icon.className).toBe('fas fa-check')
  await vi.advanceTimersByTimeAsync(400)
  expect([icon.className, classes.has('copied')]).toEqual(['fas fa-copy', false])
})

it('leaves every other click alone and says when nothing was copied', async () => {
  expect((await click({ closest: () => null })).defaultPrevented).toBe(false)
  expect(f.copy).not.toHaveBeenCalled()
  f.copy.mockRejectedValue(new Error('denied'))
  await click(button)
  expect(f.toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', message: 'denied' }))
  expect(icon.className).toBe('fas fa-copy')
})
