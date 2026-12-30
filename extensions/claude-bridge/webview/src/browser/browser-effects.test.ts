// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import button from '@kamin/bridge-ui/Button.module.css'
import modalFrame from '@kamin/bridge-ui/Modal.module.css'
import { installBrowserEffects, NOTICE_MS } from './browser-effects'

type Listener = (frame: unknown) => void

let modal: HTMLDialogElement[] = []
let plain: HTMLDialogElement[] = []
beforeEach(() => {
  modal = []
  plain = []
  // The DOM test environment does not implement dialogs: record how one opens.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { modal.push(this); this.setAttribute('open', '') }
  HTMLDialogElement.prototype.show = function (this: HTMLDialogElement) { plain.push(this); this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open') }
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

function host() {
  let listener: Listener = () => {}
  let disconnect = () => {}
  const posted: unknown[] = []
  installBrowserEffects({
    onHostMessage: (fn: Listener) => { listener = fn },
    onDisconnect: (fn: () => void) => { disconnect = fn },
    postMessage: (message: unknown) => posted.push(message),
  } as never)
  const effect = (operation: string, payload: Record<string, unknown>, id = operation) =>
    listener({ kind: 'event', channel: 'workspace:effect', args: [{ id, operation, payload }] })
  const cancel = (id: string) => listener({ kind: 'event', channel: 'workspace:effect-cancel', args: [id] })
  return { effect, posted, cancel, disconnect }
}

describe('browser host effects', () => {
  it.each(['Escape', 'Cancel'])('returns an empty selection on upload %s', async (action) => {
    const { effect, posted } = host()
    effect('upload', { multiple: true })
    const dialog = modal[0]
    if (action === 'Escape') dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    else dialog.querySelectorAll('button')[1].click()
    await vi.advanceTimersByTimeAsync(0)
    expect(dialog.isConnected).toBe(false)
    expect(posted).toContainEqual({ kind: 'send', channel: 'workspace:effect-result', args: ['upload', null] })
  })

  it('keeps question shortcuts visible until cancellation without blocking other actions', async () => {
    const { effect, cancel } = host()
    effect('message', { text: 'Answer', actions: ['Open'], shortcut: true }, 'question')
    effect('message', { text: 'Choose', actions: ['Yes', 'No'] }, 'choice')
    expect(plain).toHaveLength(1)
    expect(modal).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(plain[0].isConnected).toBe(true)
    cancel('question')
    expect(plain[0].isConnected).toBe(false)
    expect(modal[0].isConnected).toBe(true)
    cancel('choice')
  })

  it('keeps timed Open shortcuts nonmodal and independent even with identical labels', async () => {
    const { effect, posted, cancel } = host()
    const payload = { level: 'info', text: 'Finished', actions: ['Open'], durationMs: 8000 }
    for (const id of ['first', 'second', 'third']) effect('message', payload, id)
    expect(plain).toHaveLength(3)
    expect(modal).toHaveLength(0)
    expect(posted).toEqual([])
    plain[1].querySelector('button')!.click()
    cancel('third')
    await vi.advanceTimersByTimeAsync(0)
    expect(posted).toContainEqual({ kind: 'send', channel: 'workspace:effect-result', args: ['second', 'Open'] })
    expect(plain[2].isConnected).toBe(false)
    expect(plain[0].isConnected).toBe(true)
    await vi.advanceTimersByTimeAsync(8000)
    expect(plain[0].isConnected).toBe(false)
    expect(posted).toContainEqual({ kind: 'send', channel: 'workspace:effect-result', args: ['first', null] })
    expect(posted).toHaveLength(3)
  })

  it('acknowledges notices immediately and keeps dialog admission independent, with explicit overflow and cancellation', async () => {
    const { effect, posted, cancel } = host()
    for (let i = 0; i < 40; i++) effect('message', { level: 'error', text: `Failure ${i}`, actions: [] }, `notice-${i}`)
    await vi.advanceTimersByTimeAsync(0)
    expect(posted).toHaveLength(40)
    for (let i = 0; i < 32; i++) effect('container-folder', { defaultPath: '/workspace' }, `picker-${i}`)
    expect(modal).toHaveLength(32)
    effect('upload', {}, 'overflow')
    await vi.advanceTimersByTimeAsync(0)
    expect(posted).toContainEqual(expect.objectContaining({ args: ['overflow', undefined, expect.stringMatching(/pending|capacity/i)] }))
    cancel('picker-0')
    await vi.advanceTimersByTimeAsync(0)
    expect(modal[0].isConnected).toBe(false)
    effect('upload', {}, 'replacement')
    expect(modal).toHaveLength(33)
  })
  it('shows a notice without actions beside the page, not over it, and closes it by itself', async () => {
    const { effect, posted } = host()
    effect('message', { level: 'info', text: 'Using native terminal delivery for this message.', actions: [] })
    expect(plain).toHaveLength(1)
    expect(modal).toHaveLength(0)
    // Only the notices themselves accept pointer input, not the empty column.
    const stack = plain[0]!.parentElement!
    expect(stack.style).toMatchObject({ position: 'fixed', overflowY: 'auto', maxHeight: 'calc(100vh - 16px)' })
    expect(plain[0]!.style.pointerEvents).toBe('auto')
    expect(plain[0].querySelector('button')?.classList.contains(button.ghost)).toBe(true)
    await vi.advanceTimersByTimeAsync(NOTICE_MS)
    expect(document.querySelector('dialog')).toBeNull()
    expect(posted).toEqual([{ kind: 'send', channel: 'workspace:effect-result', args: ['message', null] }])
  })

  it('stacks notices one under another instead of over each other', () => {
    const { effect } = host()
    effect('message', { level: 'info', text: 'First.', actions: [] })
    effect('message', { level: 'warning', text: 'Second.' })
    expect(plain).toHaveLength(2)
    expect(plain[0]!.parentElement).toBe(plain[1]!.parentElement)
    expect([...plain[0]!.parentElement!.children]).toEqual(plain)
  })

  it.each([{ actions: undefined }, { actions: [] }])('keeps failures visible without blocking the page ($actions)', async ({ actions }) => {
    const { effect, posted } = host()
    effect('message', { level: 'error', text: 'Command outcome unknown. Check before retrying.', actions })
    effect('message', { level: 'info', text: 'Workspace connected.' })
    expect(modal).toHaveLength(0)
    expect(plain).toHaveLength(2)
    expect(plain[0]!.parentElement).toBe(plain[1]!.parentElement)
    expect(plain[0]!.textContent).toContain('Command outcome unknown. Check before retrying.')
    await vi.advanceTimersByTimeAsync(NOTICE_MS * 2)
    expect(document.querySelectorAll('dialog')).toHaveLength(1)
    expect(plain[0]!.isConnected).toBe(true)
    plain[0]!.querySelector('button')!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(document.querySelector('dialog')).toBeNull()
    expect(posted).toHaveLength(2)
    expect(posted.every(frame => (frame as { args: unknown[] }).args[1] === null)).toBe(true)
  })

  it('draws its notices and dialogs in the chat theme, not as bare browser dialogs', () => {
    const { effect } = host()
    effect('message', { level: 'info', text: 'Using native terminal delivery for this message.', actions: [] })
    effect('message', { level: 'error', text: 'Delivery failed.', actions: [] })
    expect(plain[0].classList.contains(modalFrame.modal)).toBe(true)
    expect(plain[1].querySelector('button')?.classList.contains(button.compact)).toBe(true)
    expect(plain[0]!.classList.contains('browser-effect')).toBe(true)
    expect(plain[1]!.classList.contains('level-error')).toBe(true)
    // Still the "Dismiss" button a user and the acceptance runner find by name.
    const dismiss = plain[0]!.querySelector('button')!
    expect(dismiss.textContent).toBe('Dismiss')
    expect(dismiss.classList.contains('effect-dismiss')).toBe(true)
  })

  it('keeps a message that asks for a choice modal', () => {
    const { effect } = host()
    effect('message', { level: 'warning', text: 'Replace the file?', actions: ['Replace'] })
    expect(modal).toHaveLength(1)
    expect(plain).toHaveLength(0)
  })
  it('reports the keyboard alternative instead of opening an unusable HTTP dialog', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    const { effect, posted } = host()
    effect('clipboard-read', {}, 'read')
    await vi.advanceTimersByTimeAsync(0)
    expect(modal).toHaveLength(0)
    expect(posted.at(-1)).toMatchObject({ args: ['read', undefined, 'This page cannot read the clipboard. Press Ctrl+V to paste.'] })
  })
  it('resumes machine time at the user gesture, before clipboard IO completes', async () => {
    let complete!: (value: string) => void
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: () => new Promise<string>(resolve => { complete = resolve }) } })
    const { effect, posted } = host()
    effect('clipboard-read', {}, 'clipboard')
    expect(posted).toEqual([{ kind: 'send', channel: 'workspace:effect-state', args: ['clipboard', true] }])
    modal[0].querySelector('button')!.click()
    expect(posted.at(-1)).toEqual({ kind: 'send', channel: 'workspace:effect-state', args: ['clipboard', false] })
    expect(modal[0].isConnected).toBe(true)
    complete('pasted')
    await vi.advanceTimersByTimeAsync(0)
    expect(posted.at(-1)).toEqual({ kind: 'send', channel: 'workspace:effect-result', args: ['clipboard', 'pasted'] })
  })
  it('counts alternating failures, acknowledges every event and resets after dismissal or disconnect', async () => {
    const { effect, posted, disconnect } = host()
    const notify = (n: number) => effect('message', { level: 'error', text: 'Failure ' + n % 3 }, String(n))
    for (let i = 0; i < 600; i++) notify(i)
    await vi.advanceTimersByTimeAsync(20)
    expect(plain).toHaveLength(3)
    expect(posted).toHaveLength(600)
    for (const d of plain) expect(d.querySelector('.notice-count')?.textContent).toBe('×200')
    notify(600)
    expect(plain[0].parentElement!.lastElementChild).toBe(plain[0])
    plain[0].querySelector('button')!.click()
    await vi.advanceTimersByTimeAsync(0)
    notify(603)
    expect(plain[3].querySelector('.notice-count')?.textContent).toBe('')
    disconnect()
    expect(document.querySelectorAll('.browser-notice')).toHaveLength(0)
    notify(606)
    expect(plain[4].isConnected).toBe(true)
    disconnect()
  })

  it('separates severity and expiry and renews only the matching timer', async () => {
    const { effect } = host()
    const send = (level: string, durationMs?: number) =>
      effect('message', { text: 'Slow', level, durationMs }, String(plain.length))
    send('warning', 100)
    send('warning', 150)
    send('error')
    await vi.advanceTimersByTimeAsync(80)
    send('warning', 100)
    await vi.advanceTimersByTimeAsync(75)
    expect(plain.map(d => d.isConnected)).toEqual([true, false, true])
    await vi.advanceTimersByTimeAsync(25)
    expect(plain.map(d => d.isConnected)).toEqual([false, false, true])
  })

  it('scrolls to newest bounded notices and counts consecutive duplicates', () => {
    const { effect } = host()
    effect('message', { level: 'error', text: 'First' }, 'first')
    const stack = plain[0].parentElement!
    Object.defineProperty(stack, 'scrollHeight', { get: () => stack.children.length * 50 })
    for (let index = 0; index < 50; index++) effect('message', { level: 'error', text: `Failure ${index}` }, `notice-${index}`)
    effect('message', { level: 'error', text: 'Failure 49' }, 'duplicate-1')
    effect('message', { level: 'error', text: 'Failure 49' }, 'duplicate-2')
    expect(stack.style.maxHeight).toBe('calc(100vh - 16px)')
    expect(stack.style.overflowY).toBe('auto')
    // The column's empty area must pass clicks to the page; only actual
    // notices accept pointer input, so their text can scroll the column.
    expect(stack.style.pointerEvents).toBe('none')
    expect(plain[0].style.pointerEvents).toBe('auto')
    expect(stack.children).toHaveLength(51)
    expect(stack.lastElementChild!.textContent).toContain('×3')
    expect(stack.scrollTop).toBe(stack.scrollHeight)
    expect(stack.lastElementChild!.classList.contains(modalFrame.modal)).toBe(true)
  })
})
