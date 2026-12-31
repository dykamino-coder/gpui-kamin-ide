// @vitest-environment jsdom
// 1.0.188 live round, #1919 (4): a plugin hook that waits for approval never
// runs, so it must never be silently absent. The chat page reviews every
// waiting plugin in turn and names them once; the Customize page opens one
// plugin's review only when the Compatibility view asks for it.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const send = vi.hoisted(() => vi.fn())
vi.mock('../../../lib/webview-api', async original => ({
  ...await original<object>(), sendToProgram: send,
}))
const toasts = vi.hoisted(() => ({ showToast: vi.fn() }))
vi.mock('../../../signals/toasts', () => toasts)

const approval = (pluginId: string) => ({
  pluginId,
  hooks: [{ event: 'PostToolUse', matcher: 'Bash', handler: { type: 'command', command: 'node count.mjs' }, hash: `${pluginId}-h` }],
  approvedHashes: [] as string[],
})
let container: HTMLDivElement
let listed: ReturnType<typeof approval>[]
let awaiting: (item: ReturnType<typeof approval>) => void
let reviewed: (pluginId: string) => void

beforeEach(async () => {
  vi.resetModules(); toasts.showToast.mockClear()
  ;(await import('../../../signals/ui')).initializing.value = false
  container = document.createElement('div')
  document.body.append(container)
  listed = [approval('t188cx@t188local'), approval('t188ok@t188local')]
  window.kaminBridge = {
    onPluginHooksAwaitingApproval: (fn: typeof awaiting) => { awaiting = fn; return () => {} },
    onPluginHooksReviewed: (listener: typeof reviewed) => { reviewed = listener; return () => {} },
    hooksListPendingPluginApprovals: vi.fn(async (owner?: string) => listed.filter(item => !owner || item.pluginId === owner)),
    hooksSetPluginApproval: vi.fn(async () => ({ ok: true })),
    hooksPluginApprovalUpload: vi.fn(async () => ({ ok: true })), hooksPutOffReview: vi.fn(async () => {}),
  } as unknown as Window['kaminBridge']
})
afterEach(() => {
  showPage(true)
  act(() => { render(null, container) })
  document.body.replaceChildren()
})

/** KaminIDE hides the chat while Customize is open, and the host drops the events of a hidden page. */
function showPage(shown: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, value: !shown })
  document.dispatchEvent(new Event('visibilitychange'))
}
async function settle(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
}
const title = () => container.querySelector('#plugin-hook-approval-title')?.textContent ?? null
const button = (text: string) => Array.from(container.querySelectorAll('button')).find(b => b.textContent?.trim() === text)!

it('opens the review without a notice that says the same', async () => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  expect(title()).toBe('Allow commands from t188cx@t188local?')
  expect(toasts.showToast).not.toHaveBeenCalled()
})

it('names every waiting plugin once while the chat is not on screen, then reviews each in turn', async () => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  showPage(false)
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  expect(title()).toBeNull()
  expect(toasts.showToast).toHaveBeenCalledOnce()
  expect(toasts.showToast.mock.calls[0]![0]).toMatchObject({
    title: 'Hooks wait for your approval',
    message: 't188cx@t188local, t188ok@t188local: their hooks do not run until you allow them.',
  })
  await act(async () => { showPage(true) })
  await settle()
  expect(title()).toBe('Allow commands from t188cx@t188local?')
  await act(async () => { button('Reject all').click() })
  await settle()
  expect(title()).toBe('Allow commands from t188ok@t188local?')

  // A second page of the same session does not repeat the notice.
  act(() => { render(null, container) })
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  expect(toasts.showToast).toHaveBeenCalledOnce()
})

it('says nothing when no plugin waits', async () => {
  listed = []
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  expect(toasts.showToast).not.toHaveBeenCalled()
  expect(title()).toBeNull()
})

it('opens only the plugin the Compatibility view asks for on the Customize page', async () => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  const { requestHookApproval } = await import('./hook-approval-queue')
  act(() => { render(<PluginHookApprovalModal requestedOnly />, container) })
  await settle()
  expect(title()).toBeNull()
  expect(toasts.showToast).not.toHaveBeenCalled()
  act(() => requestHookApproval('t188ok@t188local'))
  await settle()
  expect(title()).toBe('Allow commands from t188ok@t188local?')
  await act(async () => { button('Reject all').click() })
  await settle()
  expect(title()).toBeNull()
})

it('moves to the next plugin, then closes, when the reviews are saved in another page', async () => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  const [first, second] = [listed[0]!, listed[1]!]
  expect(title()).toBe(`Allow commands from ${first.pluginId}?`)

  // Its declaration changed meanwhile: it waits again, so the review stays.
  reviewed(first.pluginId)
  await settle()
  expect(title()).toBe(`Allow commands from ${first.pluginId}?`)

  listed = [second]
  reviewed(first.pluginId)
  await settle()
  expect(title()).toBe(`Allow commands from ${second.pluginId}?`)

  listed = []
  reviewed(second.pluginId)
  await settle()
  expect(title()).toBeNull()
})

it('does not skip the next plugin when the event comes before the reply to its own save', async () => {
  let reply!: (result: { ok: boolean }) => void
  window.kaminBridge.hooksSetPluginApproval = () => new Promise(resolve => { reply = resolve })
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  const [first, second] = [listed[0]!, listed[1]!]
  await act(async () => { button('Reject all').click() })
  listed = [second]
  reviewed(first.pluginId)
  await settle()
  expect(title()).toBe(`Allow commands from ${second.pluginId}?`)
  expect(button('Reject all').disabled).toBe(false)
  await act(async () => { reply({ ok: true }) })
  await settle()
  expect(title()).toBe(`Allow commands from ${second.pluginId}?`)
})
it('shows what waits now when its page is shown after a missed event', async () => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  const second = listed[1]!
  showPage(false)
  listed = [second] // the first is approved on the Compatibility page; no event comes here
  await settle()
  expect(title()).toBeNull()
  showPage(true)
  await settle()
  expect(title()).toBe(`Allow commands from ${second.pluginId}?`)

  showPage(false)
  listed = [approval('new@local')]
  showPage(true)
  await settle()
  expect(title()).toBe('Allow commands from new@local?')
  showPage(false)
  listed = []
  showPage(true)
  await settle()
  expect(title()).toBeNull()
})

it('sends what it showed with the answer, and shows the current review when the host refuses it', async () => {
  const save = vi.fn(async () => ({ ok: false, error: 'changed' }))
  window.kaminBridge.hooksSetPluginApproval = save
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  const [first, second] = [listed[0]!, listed[1]!]
  listed = [second]
  await act(async () => { button('Reject all').click() })
  await settle()
  expect(save).toHaveBeenCalledExactlyOnceWith(first.pluginId, [], { hooks: [`${first.pluginId}-h`], approved: [] })
  expect(title()).toBe(`Allow commands from ${second.pluginId}?`)
})

it('keeps a review asked for while the list is being read', async () => {
  let ask!: (data: ReturnType<typeof approval>) => void
  let answer!: (items: ReturnType<typeof approval>[]) => void
  window.kaminBridge.onPluginHooksAwaitingApproval = (listener) => { ask = listener as typeof ask; return () => {} }
  window.kaminBridge.hooksListPendingPluginApprovals = () => new Promise(resolve => { answer = resolve as typeof answer })
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  act(() => ask(approval('late@local')))
  answer([]) // read before the plugin was installed
  await settle()
  expect(title()).toBe('Allow commands from late@local?')
})
it('never draws the review of before the page was hidden, and keeps the selection of one that still waits', async () => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  const [first, second] = [listed[0]!, listed[1]!]
  const drawn: Array<string | null> = []
  const observer = new MutationObserver(() => { drawn.push(title()) })
  const box = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await act(async () => { box().click() })

  showPage(false)
  await settle()
  expect(title()).toBeNull() // what the first frame after showing has
  showPage(true)
  await settle()
  expect(title()).toBe(`Allow commands from ${first.pluginId}?`)
  expect(box().checked).toBe(true)

  showPage(false)
  await settle()
  listed = [second]
  let answer!: () => void
  window.kaminBridge.hooksListPendingPluginApprovals = () => new Promise(resolve => { answer = () => resolve(listed) })
  observer.observe(container, { childList: true, subtree: true, characterData: true })
  showPage(true)
  await settle()
  expect(title()).toBeNull()
  answer()
  await settle()
  observer.disconnect()
  expect(new Set(drawn)).toEqual(new Set([`Allow commands from ${second.pluginId}?`]))
})
it('names a project by its folder and opens its review again after an answer', async () => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  const { ProjectHooksReview } = await import('./ProjectHooksReview')
  const answered = approval('project:C:\\work\\shop')
  answered.approvedHashes = [answered.hooks[0]!.hash]
  window.kaminBridge.hooksListPendingPluginApprovals = vi.fn(async (owner?: string) => owner === answered.pluginId ? [answered] : [])
  act(() => { render(<><ProjectHooksReview folder={'C:\\work\\shop'} /><PluginHookApprovalModal requestedOnly /></>, container) })
  await settle()
  expect(container.textContent).toContain('Project hooks: all of 1 allowed')
  await act(async () => { button('Review').click() })
  await settle()
  expect(title()).toBe('Allow commands from the project shop?')
  expect(container.querySelector('#plugin-hook-approval-title-description code')?.textContent).toBe('C:\\work\\shop')
  // A page shown again reads the queue: nothing waits, and the review stays open.
  await act(async () => { showPage(false); showPage(true) })
  await settle()
  expect(title()).toBe('Allow commands from the project shop?')
})

it('puts a review off until its hooks are others', async () => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  act(() => { render(<PluginHookApprovalModal />, container) })
  await settle()
  await act(async () => { button('Not now').click() })
  expect(title()).toBe('Allow commands from t188ok@t188local?')
  expect(toasts.showToast).toHaveBeenCalledOnce()
  const dialog = container.querySelector('[role=dialog]')!
  await act(async () => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(title()).toBeNull()
  expect(window.kaminBridge.hooksSetPluginApproval).not.toHaveBeenCalled()

  reviewed('another@local')
  await settle()
  expect(title()).toBeNull()

  listed[0]!.hooks[0]!.hash = 'changed'
  reviewed('another@local')
  await settle()
  expect(title()).toBe('Allow commands from t188cx@t188local?')
})

it.each(['dismissed', 'answered'])('keeps B when a reply for A says %s', async questionEnd => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  document.documentElement.dataset.programQuestions = ''
  send.mockClear()
  listed = [approval('sample')]
  try {
    act(() => render(<PluginHookApprovalModal />, container))
    await settle()
    const ticket = send.mock.calls[0]![0].ticket
    listed = [approval('sample')]
    listed[0]!.hooks[0]!.hash = 'B'
    await act(async () => awaiting({ ...listed[0]! }))
    await act(async () => { window.dispatchEvent(new MessageEvent('message', { data: { kind: 'event', channel: 'program:question-end', args: [{ ticket, questionEnd }] } })) })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]![0].ticket).not.toBe(ticket)
    expect(window.kaminBridge.hooksPutOffReview).not.toHaveBeenCalled()
  } finally { delete document.documentElement.dataset.programQuestions }
})

it('sends Not now without blocking on a page write or reading the initial review twice', async () => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  send.mockClear()
  act(() => render(<PluginHookApprovalModal requestedOnly initial={listed[0]!} />, container))
  await settle()
  act(() => button('Not now').click())
  expect(send).toHaveBeenCalledWith({ programDialog: 'later' })
  expect(window.kaminBridge.hooksPutOffReview).not.toHaveBeenCalled()
  expect(window.kaminBridge.hooksListPendingPluginApprovals).not.toHaveBeenCalled()
})

it.each(['late reply', 'fresh read'])('checks a timed-out decision without submitting it twice: %s', async outcome => {
  const { PluginHookApprovalModal } = await import('./PluginHookApprovalModal')
  let answer!: (result: { ok: boolean }) => void
  const save = vi.fn(() => new Promise<{ ok: boolean }>(resolve => { answer = resolve }))
  window.kaminBridge.hooksSetPluginApproval = save
  send.mockClear()
  act(() => render(<PluginHookApprovalModal requestedOnly initial={listed[0]!} />, container))
  await settle()
  act(() => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  vi.useFakeTimers()
  try {
    await act(async () => { button('Allow 1 command').click() })
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(window.kaminBridge.hooksListPendingPluginApprovals).toHaveBeenCalledTimes(1)
    expect(button('Check status').disabled).toBe(false)
    expect(button('Not now').disabled).toBe(false)
    expect(button('Reject all').disabled).toBe(true)
    if (outcome === 'late reply') await act(async () => answer({ ok: true }))
    else {
      listed = []
      await act(async () => {
        button('Check status').click()
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(window.kaminBridge.hooksListPendingPluginApprovals).toHaveBeenCalledTimes(2)
    }
    expect(title()).toBeNull()
    expect(send.mock.calls.filter(([message]) => message.programDialog === 'done')).toHaveLength(1)
    expect(save).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})
