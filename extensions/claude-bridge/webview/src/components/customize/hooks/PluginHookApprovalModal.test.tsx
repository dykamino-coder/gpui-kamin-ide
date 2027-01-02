// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { initializing } from '../../../signals/ui'
import { PluginHookApprovalModal } from './PluginHookApprovalModal'
import { showToast } from '../../../signals/toasts'

vi.mock('../../../signals/toasts', () => ({ showToast: vi.fn() }))

const approval = (pluginId: string) => ({
  pluginId,
  hooks: [{ event: 'PreToolUse', matcher: 'Read', handler: { type: 'command', command: 'echo synthetic' }, hash: pluginId }],
  approvedHashes: [],
})
type Approval = ReturnType<typeof approval>
let container: HTMLDivElement
let composer: HTMLTextAreaElement
let enqueue: (item: Approval) => void
let resolvePending: (items: Approval[]) => void
let save: ReturnType<typeof vi.fn>
let uploaded: ReturnType<typeof vi.fn>
let off: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  // Keep real Preact effects/DOM, including the old deferred focus frame.
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
    return this.parentElement
  })
  composer = document.createElement('textarea')
  container = document.createElement('div')
  document.body.append(composer, container)
  composer.focus()
  save = vi.fn(async () => ({ ok: true }))
  uploaded = vi.fn(async () => ({ ok: true }))
  off = vi.fn()
  window.kaminBridge = {
    onPluginHooksAwaitingApproval: (listener: typeof enqueue) => { enqueue = listener; return off },
    onPluginHooksReviewed: () => () => {},
    hooksListPendingPluginApprovals: () => new Promise<Approval[]>(resolve => { resolvePending = resolve }),
    hooksSetPluginApproval: save,
    hooksPluginApprovalUpload: uploaded,
    hooksPutOffReview: async () => {},
  } as unknown as Window['kaminBridge']
  initializing.value = false
  act(() => { render(<PluginHookApprovalModal />, container) })
})
afterEach(() => {
  act(() => { render(null, container) })
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]')!
async function settle() {
  await act(async () => { await vi.advanceTimersByTimeAsync(20) })
}
async function pending(items: Approval[]) {
  await act(async () => { resolvePending(items) })
  await settle()
}
async function reject() {
  const button = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Reject all')!
  button.focus()
  await act(async () => { button.click() })
  await settle()
}
function tab(shiftKey = false) {
  const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
  document.activeElement!.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
}

it('keeps a changed selection on outside click and serializes approval before repaint', async () => {
  await pending([approval('first')])
  const box = dialog().querySelector<HTMLInputElement>('input[type=checkbox]')!
  act(() => box.click())
  act(() => dialog().parentElement!.click())
  const keep = [...container.querySelectorAll('button')].find(b => b.textContent === 'Keep editing')!
  expect(document.activeElement).toBe(keep)
  act(() => keep.click())
  expect(box.checked).toBe(true)
  const allow = [...dialog().querySelectorAll('button')].find(b => b.textContent === 'Allow 1 command')!
  await act(async () => { allow.click(); allow.click() })
  await settle()
  expect(save).toHaveBeenCalledOnce()
})

it('focuses mount-time pending approvals as soon as the dialog is committed', async () => {
  // No time passes: a focus put off to the next frame would come too late.
  await act(async () => { resolvePending([approval('first')]); await vi.advanceTimersByTimeAsync(0) })
  expect(document.activeElement).toBe(dialog())
})

it('keeps late composer autofocus and Tab navigation inside the dialog', async () => {
  await pending([approval('first')])
  expect(document.activeElement).toBe(dialog())
  // The composer retries autofocus while startup state is still settling.
  composer.focus()
  expect(document.activeElement).toBe(dialog())
  tab()
  expect(document.activeElement?.textContent).toBe('Select all')
  tab(true)
  // Allow stays disabled with nothing selected, so Not now is the last stop.
  expect(document.activeElement?.textContent?.trim()).toBe('Not now')
  tab()
  expect(document.activeElement?.textContent).toBe('Select all')
})

it('restores the focus from before the FIRST modal after rejecting a two-plugin queue', async () => {
  await pending([approval('first'), approval('second')])
  expect(document.activeElement).toBe(dialog())
  const restored = vi.fn()
  composer.addEventListener('focus', restored)
  await reject()
  expect(dialog().textContent).toContain('second')
  expect(restored).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(dialog())
  await reject()
  expect(dialog()).toBeNull()
  expect(document.activeElement).toBe(composer)
  expect(restored).toHaveBeenCalledOnce()
  expect(save.mock.calls.map(([id, hashes]) => [id, hashes])).toEqual([['first', []], ['second', []]])
})

it('takes a new return target for a later event and restores it on unmount', async () => {
  await pending([approval('first')])
  await reject()
  expect(document.activeElement).toBe(composer)
  const nextTarget = document.createElement('button')
  document.body.append(nextTarget)
  nextTarget.focus()
  act(() => { enqueue(approval('later')) })
  await settle()
  expect(document.activeElement).toBe(dialog())
  act(() => { render(null, container) })
  expect(document.activeElement).toBe(nextTarget)
  expect(off).toHaveBeenCalledOnce()
})

it('keeps the approval button in place and separates inspecting a command from approving it', async () => {
  await pending([approval('narrow')])
  const row = dialog().querySelector<HTMLElement>('[data-hook-row]')!
  const checkbox = row.querySelector('input')!
  const name = row.querySelector<HTMLElement>('[data-hook-name]')!
  const details = row.querySelector('button')!
  expect(name.textContent).toBe('Before reading a file')
  expect(row.querySelector('[data-hook-body]')!.textContent).toContain('echo synthetic')
  const actions = dialog().querySelector('[data-hook-actions]')!
  const allow = actions.querySelectorAll('button')[2]!
  expect(allow.disabled).toBe(true)
  expect(allow.textContent).toBe('Allow selected')
  act(() => details.click())
  expect(details.getAttribute('aria-expanded')).toBe('true')
  expect(dialog().textContent).toContain('PreToolUse')
  expect(checkbox.checked).toBe(false)
  act(() => name.click())
  expect(checkbox.checked).toBe(true)
  expect(allow.disabled).toBe(false)
  expect(allow.textContent).toBe('Allow 1 command')
})

it('closes once the answer is saved, and says when allowed hooks start working once the server has them', async () => {
  let arrive!: (result: { ok: boolean; live: boolean }) => void
  uploaded.mockReturnValue(new Promise(resolve => { arrive = resolve }))
  vi.mocked(showToast).mockClear()
  await pending([approval('first')])
  await act(async () => { container.querySelector<HTMLInputElement>('input')!.click() })
  const allow = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.startsWith('Allow'))!
  await act(async () => { allow.click() })
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) }) // a long upload is no doubt about the save
  expect(dialog()).toBeNull()
  expect(uploaded).toHaveBeenCalledExactlyOnceWith('first')
  expect(showToast).not.toHaveBeenCalled()
  await act(async () => { arrive({ ok: true, live: true }) })
  expect(vi.mocked(showToast).mock.lastCall![0]).toMatchObject({
    title: 'first: hooks allowed', message: expect.stringContaining('within a second'),
  })
})

it('says that the answer is saved when only its upload failed', async () => {
  uploaded.mockResolvedValue({ ok: false, error: 'HTTP 503' })
  await pending([approval('first')])
  await reject()
  expect(dialog()).toBeNull()
  expect(vi.mocked(showToast).mock.lastCall![0]).toMatchObject({
    type: 'error', title: 'first', message: expect.stringMatching(/^Your answer is saved, but the server did not get it: HTTP 503\./),
  })
})

it('says where a prompt hook runs and that an agent hook does not', async () => {
  const item = approval('kinds')
  const handler = (type: string) => ({ type, prompt: 'Is it safe?' }) as never
  item.hooks.push({ ...item.hooks[0]!, hash: 'p', handler: handler('prompt') }, { ...item.hooks[0]!, event: 'Stop', hash: 'a', handler: handler('agent') })
  await pending([item])
  expect([...container.querySelectorAll('[data-not-run]')].map(el => el.textContent)).toEqual([
    'Only Claude runs prompt hooks. If you allow it, the tools it checks are blocked in ChatGPT and Antigravity chats.',
    'Bridge does not run agent hooks.',
  ])
})
