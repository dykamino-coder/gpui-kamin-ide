import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

const host = vi.hoisted(() => ({ admission: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ admitted: false })), input: undefined as WorkspaceDraft | undefined }))
vi.mock('./bridge-transport', async original => ({ ...await original<object>(), inv: host.admission }))
vi.mock('./input-draft-port', () => ({ inputDraftPort: () => ({
  edit(_tab: string, change: (value: WorkspaceDraft) => WorkspaceDraft) { host.input = change(host.input ?? { text: '', attachments: [] }) } }) }))

const draft = { text: 'hello', attachments: [{ path: 'C:/a.png', name: 'a.png', ext: 'png' }] }
const wire = 'hello\nC:/a.png'
const chat = { id: 'tab', chatKey: 'chat', connectionAuthority: 'opened-1', account: 'mine', engine: 'claude' }
let stored = new Map<string, string>()

/** One page of the chat: its modules are its own, the storage is shared. */
async function page(tab: Partial<typeof chat> & { createdAt?: string } = {}) {
  vi.resetModules()
  const { tabs } = await import('../signals/tabs')
  tabs.value = [{ ...chat, ...tab } as unknown as TabInfo]
  const sends = await import('./unanswered-sends')
  const { sendMessageToTab, rememberOriginal } = await import('./send-message')
  const { receiveSubmission } = await import('../signals/submissions')
  const calls = { submitText: vi.fn(), submissionAction: vi.fn() }
  const bridge = calls as unknown as KaminBridgeApi
  const id = tab.id ?? chat.id
  return { ...sends, receiveSubmission,
    replaceHost(authority: string) {
      tabs.value = tabs.value.map(item => ({ ...item, connectionAuthority: authority }))
    }, submitText: calls.submitText,
    send() { rememberOriginal(id, wire, draft); return sendMessageToTab(bridge, id, wire) },
    async settle() { sends.settleSends(bridge, id); await new Promise(resolve => setTimeout(resolve, 0)) } }
}

beforeEach(() => {
  stored = new Map()
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value) }, removeItem: (key: string) => { stored.delete(key) } })
  host.admission.mockReset().mockResolvedValue({ admitted: false })
  host.input = undefined
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('returns once to the next page and is never sent automatically', async () => {
  ;(await page()).send()
  host.admission.mockResolvedValueOnce({ admitted: false }).mockResolvedValue({ admitted: true })
  const second = await page()
  await second.settle()
  expect(second.submitText).not.toHaveBeenCalled()
  expect(host.input).toEqual(draft)
  expect(stored.size).toBe(0)
  const third = await page()
  await third.settle()
  expect(third.submitText).not.toHaveBeenCalled()
})

it('forgets a message as soon as the host has answered it', async () => {
  const first = await page()
  const id = first.send()
  expect(stored.size).toBe(1)
  await first.settle()
  expect(first.submitText).toHaveBeenCalledTimes(1)
  first.receiveSubmission('tab', { id, state: 'queued' })
  expect(stored.size).toBe(0)
  const restarted = await page({ connectionAuthority: 'opened-2' })
  await restarted.settle()
  expect(restarted.submitText).not.toHaveBeenCalled()
  expect(host.input).toBeUndefined()
})

it.each([
  ['the program was restarted or the chat closed', { connectionAuthority: 'opened-2' }, 0],
  ['the chat came back in another tab', { id: 'other', connectionAuthority: 'opened-2' }, 0],
  ['the chat runs on another engine', { engine: 'codex' }, 0],
  ['more than a minute has passed', {}, 61_000],
])('stands in the input again and is not sent when %s', async (_name, tab, later) => {
  ;(await page()).send()
  if (later) { const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + later) }
  const next = await page(tab)
  await next.settle()
  vi.restoreAllMocks()
  expect(next.submitText).not.toHaveBeenCalled()
  expect(host.input).toEqual(draft)
  expect(stored.size).toBe(0)
})

it('stands in the input again after an Escape', async () => {
  const first = await page()
  first.send()
  first.takeBackSends('tab')
  const next = await page()
  await next.settle()
  expect(next.submitText).not.toHaveBeenCalled()
  expect(host.input).toEqual(draft)
})

it('leaves the input alone when the host had taken the message after all', async () => {
  (await page()).send()
  host.admission.mockResolvedValue({ admitted: true })
  const next = await page({ connectionAuthority: 'opened-2' })
  await next.settle()
  expect(host.input).toBeUndefined()
  expect(stored.size).toBe(0)
})

it('neither sends nor shows it under another account, and has it when that one is back', async () => {
  (await page()).send()
  const other = await page({ connectionAuthority: 'opened-2', account: 'theirs' })
  await other.settle()
  expect(host.admission).not.toHaveBeenCalled()
  expect(host.input).toBeUndefined()
  await (await page({ connectionAuthority: 'opened-3' })).settle()
  expect(host.input).toEqual(draft)
})

it('waits for a further page when this one gets no answer either', async () => {
  (await page()).send()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  host.admission.mockRejectedValueOnce(new Error('page ended'))
  await (await page()).settle()
  expect(stored.size).toBe(1)
  const third = await page()
  host.admission.mockResolvedValueOnce({ admitted: false }).mockResolvedValue({ admitted: true })
  await third.settle()
  expect(third.submitText).not.toHaveBeenCalled()
  expect(host.input).toEqual(draft)
  expect(stored.size).toBe(0)
  warn.mockRestore()
})

it('is not kept when it was refused on the spot: the composer still holds it', async () => {
  const first = await page()
  first.submitText.mockImplementation(() => { throw new Error('transport failed') })
  expect(() => first.send()).toThrow('transport failed')
  expect(stored.size).toBe(0)
})

it('joins what was typed since, and is not doubled when the input was never cleared', async () => {
  (await page()).send()
  host.input = { text: 'next thought', attachments: [] }
  await (await page({ connectionAuthority: 'opened-2' })).settle()
  expect(host.input).toEqual({ text: 'hello\nnext thought', attachments: draft.attachments })
  ;(await page()).send()
  host.input = structuredClone(draft)
  await (await page({ connectionAuthority: 'opened-2' })).settle()
  expect(host.input).toEqual(draft)
})

it('is still held during the admission check, so that an Escape reaches it', async () => {
  (await page()).send()
  const next = await page()
  let answer: (value: unknown) => void = () => {}
  host.admission.mockReturnValue(new Promise(resolve => { answer = resolve }))
  await next.settle()
  expect(next.settlingSends('tab')).toBe(true)
  answer({ admitted: true })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(next.settlingSends('tab')).toBe(false)
})

it('keeps a live page and returns a missing Enter once', async () => {
  const first = await page({ createdAt: '2026-01-01' })
  const id = first.send()
  first.replaceHost('replacement')
  host.admission.mockResolvedValueOnce({ admitted: false }).mockResolvedValue({ admitted: true })
  await first.settle()
  await first.settle()
  expect(first.submitText.mock.calls).toEqual([['tab', wire, id, draft]])
  expect(host.input).toEqual(draft)
  expect(stored.size).toBe(0)
})

it('a lost receipt alone never resends an admitted Enter on a live page', async () => {
  const first = await page({ createdAt: '2026-01-01' })
  first.send()
  first.replaceHost('replacement')
  host.admission.mockResolvedValue({ admitted: true })
  await first.settle()
  expect(first.submitText).toHaveBeenCalledTimes(1)
  expect(stored.size).toBe(0)
})

it('Escape during the admission check wins, even with a new draft already in the input', async () => {
  const first = await page({ createdAt: '2026-01-01' })
  first.send()
  first.replaceHost('replacement')
  host.input = { text: 'next', attachments: [] }
  let resolve!: (value: { admitted: boolean }) => void
  host.admission.mockReturnValueOnce(new Promise(done => { resolve = done }))
  await first.settle()
  first.takeBackSends('tab')
  resolve({ admitted: false })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(first.submitText).toHaveBeenCalledTimes(1)
  expect(host.input.text).toBe('hello\nnext')
  expect(stored.size).toBe(0)
})

it('only one view takes a missing Enter when both negative answers arrive together', async () => {
  const first = await page()
  first.send()
  first.replaceHost('next')
  const zen = await page({ connectionAuthority: 'next' })
  host.input = { text: 'newer', attachments: [] }
  await Promise.all([first.settle(), zen.settle()])
  expect(first.submitText).toHaveBeenCalledTimes(1)
  expect(zen.submitText).not.toHaveBeenCalled()
  expect(host.input.text).toBe('hello\nnewer')
  expect(stored.size).toBe(0)
})

it('rechecks after another host dies during the admission request', async () => {
  const first = await page({ createdAt: '2026-01-01' })
  const id = first.send()
  let resolve!: (value: { admitted: boolean }) => void
  host.admission.mockReturnValueOnce(new Promise(done => { resolve = done }))
    .mockResolvedValueOnce({ admitted: false }).mockResolvedValue({ admitted: true })
  first.replaceHost('replacement')
  await first.settle()
  first.replaceHost('next')
  await first.settle()
  resolve({ admitted: false })
  await vi.waitFor(() => { expect(stored.size).toBe(0) })
  expect(first.submitText.mock.calls).toEqual([['tab', wire, id, draft]])
  expect(host.input).toEqual(draft)
})

it('never mistakes an incomplete admission answer for permission to repeat an Enter', async () => {
  const first = await page({ createdAt: '2026-01-01' })
  first.send()
  first.replaceHost('replacement')
  host.admission.mockResolvedValueOnce({})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await first.settle()
    expect(first.submitText).toHaveBeenCalledTimes(1)
    expect(stored.size).toBe(1)
    const { submissions } = await import('../signals/submissions')
    expect(submissions.peek().get('tab')?.[0]?.warning).toContain('Delivery is unknown')
    await first.settle()
    expect(host.input).toEqual(draft)
    expect(stored.size).toBe(0)
  } finally { warn.mockRestore() }
})

it('a retained sender cannot reclaim an Enter already taken back and edited in Zen', async () => {
  const sender = await page()
  sender.send()
  sender.replaceHost('next')
  const zen = await page({ connectionAuthority: 'next' })
  zen.takeBackSends('tab')
  await zen.settle()
  expect(host.input).toEqual(draft)
  host.input = { text: 'correction', attachments: [] }
  await sender.settle()
  expect(sender.submitText).toHaveBeenCalledTimes(1)
  expect(host.input.text).toBe('correction')
  expect(stored.size).toBe(0)
})
