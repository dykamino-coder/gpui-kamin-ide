// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SourceInfo, SourceItem, SourceList, SourceOffer, SourceProgress, SourceSelection, SourceTransfer } from '@kamin/bridge-contracts/extension-source'

const bridge = vi.hoisted(() => ({
  getSources: vi.fn<() => Promise<SourceInfo[]>>(),
  listSource: vi.fn<() => Promise<SourceList>>(),
  takeFromSource: vi.fn<(source: string, keys: string[], selection: SourceSelection) => Promise<SourceTransfer>>(),
  leaveInSource: vi.fn(async () => {}),
  getSourceOffer: vi.fn<() => Promise<SourceOffer>>(),
  putOffSource: vi.fn(async (_source: string) => {}),
  progress: (_at: SourceProgress) => {},
  onSourceProgress: (listener: (at: SourceProgress) => void) => { bridge.progress = listener; return () => {} },
}))
const showToast = vi.hoisted(() => vi.fn())
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
vi.mock('../../../signals/toasts', () => ({ showToast }))

const { SourcesPanel } = await import('./SourcesPanel')
const { SourceOfferModal } = await import('./SourceOfferModal')
const { hasToken, initializing } = await import('../../../signals/ui')

const item = (key: string, more: Partial<SourceItem> = {}): SourceItem =>
  ({ key, kind: key.split('/')[0] as SourceItem['kind'], name: key.split('/')[1]!, state: 'new', ...more })
const listOf = (...items: SourceItem[]): SourceList => ({ source: 'claude', items, unreadable: [] })
const lint = item('plugin/lint', { needs: ['marketplace/shop'], hooks: ['Stop'] })
const guard = item('hook/1f', { name: 'PreToolUse · Bash', description: 'node guard.mjs' })

const CLAUDE: SourceInfo = { id: 'claude', name: 'Claude Code', folder: '~/.claude' }

Element.prototype.scrollIntoView = () => {}
const root = document.createElement('div')
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const show = async (page: preact.JSX.Element) => { await act(() => render(page, root)); await settle() }
const button = (name: string | RegExp) => [...root.querySelectorAll('button')].find(({ textContent }) => typeof name === 'string' ? textContent!.trim() === name : name.test(textContent!))!
const click = async (element: HTMLElement) => { await act(() => element.click()); await settle() }
const box = (key: string) => root.querySelector<HTMLInputElement>(`[data-source-item="${key}"] input`)!
const search = async (text: string) => {
  const field = root.querySelector<HTMLInputElement>('input[type=search]')!
  field.value = text
  await act(() => { field.dispatchEvent(new Event('input', { bubbles: true })) })
}
const row = (key: string) => root.querySelector(`[data-source-item="${key}"]`)!.textContent!

beforeEach(() => {
  document.body.append(root)
  vi.clearAllMocks()
  bridge.getSources.mockResolvedValue([CLAUDE])
  hasToken.value = true
  initializing.value = false
})
afterEach(() => { render(null, root); root.remove() })

it('brings what was chosen with what it needs, and nothing before that', async () => {
  bridge.listSource.mockResolvedValue(listOf(lint, item('marketplace/shop'), item('skill/review')))
  bridge.takeFromSource.mockResolvedValue({ brought: ['plugin/lint', 'marketplace/shop'], failed: [] })
  await show(<SourcesPanel />)
  expect([...root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].some(({ checked }) => checked)).toBe(false)
  expect(button('Bring').disabled).toBe(true)
  await click(box('plugin/lint'))
  expect([box('marketplace/shop').checked, box('marketplace/shop').disabled]).toEqual([true, true])
  expect(row('marketplace/shop')).toContain('needed by lint')
  expect(bridge.takeFromSource).not.toHaveBeenCalled()
  await click(button('Bring 2 items'))
  expect(bridge.takeFromSource).toHaveBeenCalledWith('claude', ['plugin/lint', 'marketplace/shop'], expect.objectContaining({ operation: expect.any(String) }))
  expect(root.textContent).toContain('2 items brought into KBridge.')
  expect(showToast).not.toHaveBeenCalled()
})

it('chooses a group without what replaces the person\'s own', async () => {
  bridge.listSource.mockResolvedValue(listOf(item('skill/new'), item('skill/both', { state: 'both' }), item('skill/kept', { state: 'kept' }), item('skill/same', { state: 'same' })))
  await show(<SourcesPanel />)
  await click(root.querySelector<HTMLElement>('section input')!)
  expect(['new', 'both', 'kept'].map(name => box(`skill/${name}`).checked)).toEqual([true, false, false])
  expect(box('skill/same')).toBeNull()
  await click(box('skill/both'))
  await click(button('Bring 2 items'))
  expect(bridge.takeFromSource).toHaveBeenCalledWith('claude', ['skill/new', 'skill/both'], expect.objectContaining({ operation: expect.any(String) }))
})

it('shows how far it is, names what did not come, brings only that again, and gives it up', async () => {
  const failure = { key: 'hook/1f', name: guard.name, error: 'The disk is full.', detail: 'ENOSPC: write' }
  bridge.listSource.mockResolvedValueOnce(listOf(guard, item('skill/review')))
    .mockResolvedValue(listOf({ ...guard, error: failure.error, detail: failure.detail }, item('skill/review', { state: 'same' })))
  let end!: (result: SourceTransfer) => void
  bridge.takeFromSource.mockReturnValueOnce(new Promise(resolve => { end = resolve })).mockResolvedValue({ brought: [], failed: [failure] })
  await show(<SourcesPanel />)
  await click(button('Select all 1'))
  await click(box('hook/1f'))
  vi.useFakeTimers()
  try {
    await act(() => button('Bring 2 items').click())
    await act(() => bridge.progress({ operation: bridge.takeFromSource.mock.calls[0]![2].operation, source: 'claude', done: 1, total: 2, name: 'review' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(399) })
    expect(root.querySelector('[role=progressbar]')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  } finally { vi.useRealTimers() }
  expect(root.querySelector('[role=progressbar]')!.textContent).toBe('1 of 2 · review')
  await act(() => end({ brought: ['skill/review'], failed: [failure] }))
  await settle()
  // The reason stands once, in the row; from the result one gets to a row that is not shown.
  expect(root.querySelector('[role=status]')!.textContent).toBe('1 item brought into KBridge.1 item not brought.ShowRetry')
  expect(row('hook/1f')).toContain('Was not brought: The disk is full.ENOSPC: write')
  await search('review')
  expect(root.querySelector('[data-source-item="hook/1f"]')).toBeNull()
  await click(button('Show'))
  expect(document.activeElement).toBe(box('hook/1f'))
  await click(button('Retry'))
  expect(bridge.takeFromSource).toHaveBeenLastCalledWith('claude', ['hook/1f'], expect.objectContaining({ operation: expect.any(String) }))
  bridge.leaveInSource.mockRejectedValueOnce(new Error('KBridge has no access to ~/.kbridge/sources.json.'))
  await click(button("Don't bring"))
  expect(row('hook/1f')).toContain('Could not be given up: KBridge has no access to ~/.kbridge/sources.json.')
  expect(row('hook/1f')).toContain('Was not brought')
  bridge.listSource.mockResolvedValue(listOf(guard))
  await click(button("Don't bring"))
  expect(bridge.leaveInSource).toHaveBeenCalledWith('claude', ['hook/1f'])
  expect(root.textContent).not.toMatch(/The disk is full\.|given up/)
  expect(box('hook/1f').checked).toBe(false)
})

it('filters and finds, and reads the folder only while the page is shown', async () => {
  bridge.listSource.mockResolvedValue(listOf(item('skill/review'), item('skill/deploy', { state: 'changed' }), item('skill/old', { state: 'same' })))
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  await show(<SourcesPanel />)
  expect(bridge.listSource).not.toHaveBeenCalled()
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  await settle()
  const rows = () => [...root.querySelectorAll('[data-source-item]')].map(element => element.getAttribute('data-source-item'))
  await click(button(/^Changed/))
  expect(rows()).toEqual(['skill/deploy'])
  await click(button('All'))
  await search('rev')
  expect(rows()).toEqual(['skill/review'])
})

it('asks at the first start for all that was in use with one press, and shows the things and the commands on request', async () => {
  const off = item('plugin/off', { off: true })
  bridge.getSourceOffer.mockResolvedValue({ left: 5, list: listOf(lint, off, item('marketplace/shop'), guard, item('connector/github', { signInAgain: true })) })
  bridge.listSource.mockResolvedValue(listOf(off, item('connector/github', { state: 'same', signInAgain: true })))
  bridge.takeFromSource.mockResolvedValue({ brought: ['plugin/lint', 'marketplace/shop', 'hook/1f', 'connector/github'], failed: [] })
  await show(<SourceOfferModal />)
  const text = () => root.querySelector('[role=dialog]')!.textContent!
  expect(text()).toContain('Disabled items in Claude Code are skipped.')
  expect(text()).toContain('Items you skip will stop working here.')
  expect(text()).toContain('node guard.mjs')
  expect(text()).toContain('Not selected')
  await click(button(/^Hooks/))
  expect(document.activeElement).toBe(box('hook/1f'))
  expect(row('hook/1f')).toContain('node guard.mjs')
  expect(row('plugin/lint')).toContain('Runs commands automatically when a reply ends')
  expect(box('plugin/off').checked).toBe(false)
  for (const key of ['plugin/lint', 'hook/1f', 'connector/github']) {
    expect(box(key).checked).toBe(false)
    await click(box(key))
  }
  expect(button('New')).toBeUndefined()
  await click(root.querySelector<HTMLElement>('[aria-label=Back]')!)
  await click(button('Bring 4 items'))
  expect(bridge.takeFromSource).toHaveBeenCalledWith('claude', ['marketplace/shop', 'plugin/lint', 'hook/1f', 'connector/github'], expect.objectContaining({ operation: expect.any(String) }))
  expect(root.querySelector('[role=status]')!.textContent).toBe('Sign in again in Customize → MCP Servers: github.')
  expect(text()).toContain('Your setup from Claude Code is here4 items were copied to KBridge.')
  await click(button('Done'))
  expect(root.querySelector('[role=dialog]')).toBeNull()
  expect(showToast).not.toHaveBeenCalled()
  expect(bridge.putOffSource).not.toHaveBeenCalled()
})

it('is put off with one button, stays open for what failed, and does not come before the sign-in', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 1, list: listOf(guard) })
  hasToken.value = false
  await show(<SourceOfferModal />)
  expect(root.querySelector('[role=dialog]')).toBeNull()
  await act(() => { hasToken.value = true })
  await settle()
  bridge.takeFromSource.mockResolvedValue({ brought: [], failed: [{ key: 'hook/1f', name: guard.name, error: 'No.' }] })
  bridge.listSource.mockResolvedValue(listOf({ ...guard, error: 'No.' }))
  await click(button(/^Hooks/))
  await click(box('hook/1f'))
  await click(root.querySelector<HTMLElement>('[aria-label=Back]')!)
  await click(button('Bring 1 item'))
  expect(root.querySelector('[role=dialog]')!.textContent).toContain('1 item not brought.')
  await click(button('Show'))
  expect(row('hook/1f')).toContain('Was not brought: No.')
  await click(button('Not now'))
  expect(bridge.putOffSource).toHaveBeenCalledTimes(1)
  expect(root.querySelector('[role=dialog]')).toBeNull()
  expect(showToast).not.toHaveBeenCalled()
})

it('speaks of no loss on a first install', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 2, fresh: true, list: listOf(guard, item('plugin/off', { off: true })) })
  await show(<SourceOfferModal />)
  const text = root.querySelector('[role=dialog]')!.textContent!
  expect(text).toContain('Your originals stay in Claude Code.')
  expect(text).toContain('Only bring hooks you trust.')
  expect(text).not.toMatch(/no longer|until now|stops working/i)
})

it('is built from the programs found: one after another at the start, side by side on the page, or none', async () => {
  const other = { id: 'other' as 'claude', name: 'Other', folder: '~/.other' }
  bridge.getSources.mockResolvedValue([CLAUDE, other])
  bridge.getSourceOffer.mockResolvedValue({ left: 1, list: listOf(guard) })
  await show(<SourceOfferModal />)
  const title = () => root.querySelector('h2')?.textContent?.trim()
  expect(title()).toBe('Bring your setup from Claude Code?')
  await click(button('Not now'))
  expect(title()).toBe('Bring your setup from Other?')
  await click(button('Not now'))
  expect(root.querySelector('[role=dialog]')).toBeNull()
  expect(bridge.putOffSource.mock.calls).toEqual([['claude'], ['other']])

  bridge.listSource.mockResolvedValue(listOf(guard))
  await show(<SourcesPanel />)
  await click(button('Other'))
  expect(title()).toBe('Bring from Other')
  expect(bridge.listSource).toHaveBeenLastCalledWith('other')
  bridge.getSources.mockResolvedValue([])
  await show(<SourcesPanel key="none" />)
  expect(root.textContent).toContain('No other program with plugins, hooks or skills was found')
})

it('reads a program when its turn comes: what came from the one before is not new any more', async () => {
  const other = { id: 'other' as 'claude', name: 'Other', folder: '~/.other' }
  bridge.getSources.mockResolvedValue([CLAUDE, other])
  bridge.getSourceOffer.mockResolvedValueOnce({ left: 1, list: listOf(item('skill/review')) })
    .mockResolvedValue({ left: 1, list: listOf(item('skill/review', { state: 'both' }), item('skill/deploy')) })
  bridge.takeFromSource.mockResolvedValue({ brought: ['skill/review'], failed: [] })
  bridge.listSource.mockResolvedValue(listOf(item('skill/review', { state: 'same' })))
  await show(<SourceOfferModal />)
  expect(bridge.getSourceOffer.mock.calls).toEqual([['claude']])
  await click(button('Bring 1 item'))
  await click(button('Done'))
  expect(bridge.getSourceOffer.mock.calls).toEqual([['claude'], ['other']])
  await click(button('Choose items…'))
  expect([box('skill/review').checked, box('skill/deploy').checked]).toEqual([false, true])
})

it('asks about the other programs when one cannot be read', async () => {
  bridge.getSources.mockResolvedValue([CLAUDE, { id: 'other' as 'claude', name: 'Other', folder: '~/.other' }])
  bridge.getSourceOffer.mockRejectedValueOnce(new Error('busy')).mockResolvedValue({ left: 1, list: listOf(guard) })
  await show(<SourceOfferModal />)
  expect(root.querySelector('h2')!.textContent).toBe('Bring your setup from Other?')
  expect(bridge.putOffSource).not.toHaveBeenCalled()
})

it('says what is different in Bridge, and what has no place in it', async () => {
  bridge.listSource.mockResolvedValue({ ...listOf(item('rule/style', { notes: ['Comes without model'] })), stays: ['the sandbox', 'the notify command'] })
  await show(<SourcesPanel />)
  expect(row('rule/style')).toContain('Comes without model')
  expect(root.textContent).toContain('Stays only in Claude Code: the sandbox; the notify command.')
  await search('style')
  expect(root.textContent).not.toContain('Stays only')
})

it('updates the summary, trust warning and count after changing the selection', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 3, fresh: true, list: listOf(guard, item('plugin/clean'), item('skill/docs', { state: 'kept' })) })
  await show(<SourceOfferModal />)
  expect(button('Bring 1 item')).toBeDefined()
  await click(button('Choose items…'))
  await click(box('hook/1f'))
  await click(box('skill/docs'))
  await click(root.querySelector<HTMLElement>('[aria-label=Back]')!)
  expect(button(/^Hooks/).textContent).toContain('node guard.mjs')
  expect(button(/^Skills/).textContent).toContain('docs')
  expect(root.textContent).toContain('replaces existing versions')
  await click(button('Choose items…'))
  await click(button('Clear selection'))
  await click(root.querySelector<HTMLElement>('[aria-label=Back]')!)
  expect(button('Bring').disabled).toBe(true)
  expect(button('Choose items…').disabled).toBe(false)
})

it('explains a surviving permission and requires a new choice before another import', async () => {
  const entry = item('setting/project-connectors')
  const error = 'Folder permissions were saved. All-folder permissions were not saved. The disk is full.'
  const failure = { key: entry.key, name: entry.name, partial: true as const, error }
  bridge.listSource.mockResolvedValueOnce(listOf(entry)).mockResolvedValue(listOf({ ...entry, ...failure, state: 'both' }))
  bridge.takeFromSource.mockResolvedValue({ brought: [], failed: [failure], review: [entry.key] })
  await show(<SourcesPanel />)
  await click(box(entry.key))
  await click(button('Bring 1 item'))
  expect(row(entry.key)).toContain(error)
  expect(root.textContent).toContain('1 item partly brought')
  expect(root.textContent).not.toMatch(/not brought|Retry/i)
  expect(box(entry.key).checked).toBe(false)
  await click(button('Review changes'))
  expect(document.activeElement).toBe(box(entry.key))
  expect(bridge.takeFromSource).toHaveBeenCalledTimes(1)
})

it('shows a cleanup warning next to a completed transfer without offering Retry', async () => {
  const skill = item('skill/a', { state: 'both' })
  bridge.listSource.mockResolvedValueOnce(listOf(skill)).mockResolvedValue(listOf({ ...skill, state: 'same' }))
  bridge.takeFromSource.mockResolvedValue({ brought: [skill.key], failed: [], warning: 'Old copy in use.' })
  await show(<SourcesPanel />)
  await click(box(skill.key))
  await click(button('Bring 1 item'))
  expect(root.textContent).toContain('1 item brought into KBridge')
  expect(root.textContent).toContain('Old copy in use.')
  expect(root.textContent).not.toMatch(/not brought|Retry/i)
})

it('offers an explicit second choice to finish plugin setup from Review changes', async () => {
  const entry = item('plugin/a@shop')
  const failure = { key: entry.key, name: entry.name, partial: true as const, error: 'Setup did not finish.' }
  bridge.listSource.mockResolvedValueOnce(listOf(entry)).mockResolvedValue(listOf({ ...entry, ...failure, state: 'both', settingsOnly: true }))
  bridge.takeFromSource.mockResolvedValueOnce({ brought: [], failed: [failure], review: [entry.key] })
  await show(<SourcesPanel />)
  if (!box(entry.key).checked) await click(box(entry.key))
  await click(button('Bring 1 item'))
  await click(button('Review changes'))
  expect(document.activeElement).toBe(box(entry.key))
  expect(box(entry.key).checked).toBe(false)
  expect(row(entry.key)).toContain('Bring missing settings only')
  expect(row(entry.key)).not.toMatch(/In KBridge|replaces/)
  bridge.listSource.mockResolvedValue(listOf({ ...entry, state: 'same' }))
  bridge.takeFromSource.mockResolvedValue({ brought: [entry.key], failed: [] })
  await click(box(entry.key))
  await click(button('Bring 1 item'))
  expect(bridge.takeFromSource).toHaveBeenCalledTimes(2)
  expect(row(entry.key)).toContain('In KBridge')
  expect(row(entry.key)).not.toContain('Partly brought')
})
