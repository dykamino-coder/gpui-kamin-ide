// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ listeners: new Map<string, (...args: any[]) => void>(), invoke: vi.fn() }))
vi.mock('../lib/bridge-transport', () => ({ invShown: f.invoke, sub: (name: string, fn: (...args: any[]) => void) => f.listeners.set(name, fn) }))
vi.mock('../lib/webview-api', () => ({ vscodeApi: { getState: () => null, setState: vi.fn() } }))
import { connectDrafts, DraftNotice, returnSubmission } from './drafts'
import { activateSession } from './shell/session-actions'
vi.mock('./shell/session-actions', () => ({ activateSession: vi.fn() }))
import { bindOwnedDraft, draftOwner, draftOperations, resetOwnedDraft, startDraftOperation, writeDraft } from '../lib/draft-owner'
import { useInputDraft } from '../components/input-bar/useInputDraft'
import { activeTabId, tabs } from '../signals/tabs'
import { engineCatalogs } from '../signals/agent'

function RetainOwners() { useInputDraft({ tabId: undefined, textareaRef: { current: null }, setHasText() {} }); return null }
const root = document.createElement('div')
afterEach(() => { act(() => render(null, root)) })
function list(ids: string[]) {
  act(() => { tabs.value = ids.map(id => ({ id, engine: 'claude', status: 'connected' } as typeof tabs.value[number])); render(<RetainOwners />, root) })
  f.listeners.get('tab:list-changed')!(ids.map(id => ({ id })))
}

it('leaves the folder of a recovered draft and its notice to the host', async () => {
  const createTab = vi.fn(async () => 'rescue')
  const prior = window.kaminBridge
  window.kaminBridge = { createTab, getConfig: async () => ({ engine: 'codex', model: 'default', effort: 'high' }) } as unknown as typeof prior
  f.invoke.mockImplementation(async (channel, _id, _base, value) => channel === 'workspace:draft:update'
    ? { accepted: true, state: { revision: 1, value } }
    : { revision: 0, value: { text: '', attachments: [] } })
  try {
    connectDrafts()
    const selection = { engine: 'claude', model: 'claude-haiku-5-5', effort: 'low' }
    await returnSubmission(['closed', 'pending', 'id'], true, '/work/sub', 1, selection)
    expect(createTab).toHaveBeenCalledWith({ cwd: '/work/sub', backgroundDraft: true, ...selection })
    expect(activateSession).not.toHaveBeenCalled()
  } finally { window.kaminBridge = prior }
})

it('names a missing model of a recovered draft until another is picked, and tells the host when dismissed', () => {
  f.invoke.mockResolvedValue({ revision: 1, value: { text: 'waits', attachments: [] } })
  const chat = (model: string, goesTo?: { engine: string; model: string }) => act(() => {
    tabs.value = [{ id: 'recovered', engine: 'claude', model, goesTo, status: 'connected' } as typeof tabs.value[number]] })
  const told = () => act(() => f.listeners.get('workspace:draft:notice')!('recovered', 'The original chat closed.', { engine: 'claude', model: 'gone-model' }))
  connectDrafts()
  engineCatalogs.value = { claude: { engine: 'claude', models: [{ id: 'here', model: 'here' }] } } as unknown as typeof engineCatalogs.value
  chat('gone-model')
  activeTabId.value = 'recovered'
  act(() => render(<DraftNotice problemsOnly />, root))
  told()
  expect(root.textContent).toContain('The model gone-model is unavailable. Choose another before sending. The original chat closed.')
  chat('here')
  expect(root.textContent).toContain('The original chat closed.')
  expect(root.textContent).not.toContain('unavailable')
  chat('here', { engine: 'claude', model: 'gone-too' })
  expect(root.textContent).toContain('The model gone-too is unavailable.')
  act(() => { engineCatalogs.value = {} })
  expect(root.textContent).toContain('Could not verify the model gone-too.')
  act(() => root.querySelector('button')!.click())
  expect(root.textContent).toBe('')
  expect(f.invoke).toHaveBeenCalledWith('workspace:draft:dismiss', 'recovered')
  // A notice that is not of a recovered draft is this page's own.
  f.invoke.mockClear()
  act(() => f.listeners.get('workspace:draft:notice')!('recovered', 'Not sent.'))
  act(() => root.querySelector('button')!.click())
  expect(f.invoke).not.toHaveBeenCalledWith('workspace:draft:dismiss', 'recovered')
})

it('A4 releases the closed owner and its host watch before reconnect', async () => {
  f.invoke.mockResolvedValue({ revision: 0, value: { text: '', attachments: [] } })
  connectDrafts()
  list(['closed-chat'])
  const owner = draftOwner('closed-chat')
  const unbind = bindOwnedDraft('closed-chat', () => {})
  await Promise.resolve(); await Promise.resolve()
  list([])
  unbind()
  f.invoke.mockClear()
  f.listeners.get('bridge:reconnected')!()
  await Promise.resolve(); await Promise.resolve()
  expect(f.invoke).not.toHaveBeenCalled()
  expect(draftOwner('closed-chat')).not.toBe(owner)
})

it('returns the unconfirmed head before the local tail, including the original files', async () => {
  const id = 'local-cancel'
  let value = { text: '', attachments: [] }
  f.invoke.mockImplementation(async (channel, _id, base, patch) => {
    if (channel !== 'workspace:draft:update') return { revision: 0, value }
    value = { ...value, ...patch }
    return { accepted: true, state: { revision: base + 1, value } }
  })
  connectDrafts()
  const file = { path: '/work/note.txt', name: 'note.txt', ext: 'txt' }
  await returnSubmission([id, 'second', 'two'], false, '', 2)
  await returnSubmission([id, 'third', 'three'], false, '', 3)
  await returnSubmission([id, 'wire', 'one', { text: 'first', attachments: [file] }], false, '', 1)
  expect(value.text).toBe('first\nsecond\nthird')
  expect(value.attachments).toMatchObject([file])
})

it('round3 B2 closing a tab releases failed file tasks and the host watch before reconnect', async () => {
  f.invoke.mockResolvedValue({ revision: 0, value: { text: '', attachments: [] } })
  connectDrafts()
  list(['failed-closed-chat'])
  const owner = draftOwner('failed-closed-chat')
  const unbind = bindOwnedDraft(owner.tabId, () => {})
  const task = vi.fn(async () => { throw new Error('upload failed') })
  const operation = startDraftOperation(owner, 'large file', task)
  await operation.done
  expect(operation.status).toBe('failed')
  list([]); unbind()
  f.invoke.mockClear(); f.listeners.get('bridge:reconnected')!()
  await Promise.resolve(); await Promise.resolve()
  expect(draftOperations.peek()).not.toContain(operation)
  operation.retry(); await operation.done
  expect(task).toHaveBeenCalledTimes(1)
  expect(f.invoke).not.toHaveBeenCalled()
})

it('why a message came back is said until the message is sent again', async () => {
  f.invoke.mockResolvedValue({ revision: 1, value: { text: 'again', attachments: [] } })
  connectDrafts()
  activeTabId.value = 'returned-chat'
  const unbind = bindOwnedDraft('returned-chat', () => {})
  act(() => render(<DraftNotice problemsOnly />, root))
  act(() => f.listeners.get('workspace:draft:notice')!('returned-chat', 'Not sent: the session ended.'))
  act(() => writeDraft(draftOwner('returned-chat'), { text: 'again, please', attachments: [] }))
  expect(root.textContent).toContain('Not sent: the session ended.')
  act(() => resetOwnedDraft('returned-chat'))
  expect(root.textContent).toBe('')
  unbind()
})

/** The message was refused after the person typed on: the host put it into the
 *  draft before the typed text reached it. */
async function refusedWhileTyping(id: string, reason?: string) {
  let state = { revision: 1, value: { text: '', attachments: [] } }
  f.invoke.mockImplementation(async (channel: string, _id: string, base: number, value: { text: string }) => {
    if (channel !== 'workspace:draft:update') return state
    const accepted = base === state.revision
    if (accepted) state = { revision: base + 1, value: { text: value.text, attachments: [] } }
    return { accepted, state }
  })
  const settled = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
  connectDrafts()
  activeTabId.value = id
  let input = ''
  const unbind = bindOwnedDraft(id, value => { input = value.text })
  act(() => render(<DraftNotice problemsOnly />, root))
  await settled()
  const refused = { text: 'the refused message', attachments: [] }
  state = { revision: 2, value: refused }
  act(() => writeDraft(draftOwner(id), { text: 'typed after', attachments: [] }))
  act(() => f.listeners.get('workspace:draft:state')!(id, { ...state, returned: refused }))
  if (reason) act(() => f.listeners.get('workspace:draft:notice')!(id, reason))
  await settled()
  const press = async (label: string) => {
    act(() => [...root.querySelectorAll('button')].find(button => button.textContent === label)!.click())
    await settled()
  }
  return { press, unbind, input: () => input, stored: () => state.value.text }
}
const OFFER = 'Your message was not sent: the refused message. What you typed after it stays in the input.'

it('why a message was refused and the button that puts it back are in one notice', async () => {
  const page = await refusedWhileTyping('reason-and-offer', 'Blocked by a hook.')
  expect(root.querySelectorAll('[role="alert"]')).toHaveLength(1)
  expect(root.querySelector('[role="alert"] > span')!.textContent).toBe('Blocked by a hook.' + OFFER)
  expect([...root.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Put it back in front', 'Discard it'])
  await page.press('Put it back in front')
  expect(page.input()).toBe('the refused message\ntyped after')
  expect(page.stored()).toBe('the refused message\ntyped after')
  expect(root.textContent).toBe('')
  page.unbind()
})

it('discarding the refused message settles its reason too and keeps the typed text', async () => {
  const page = await refusedWhileTyping('reason-and-discard', 'Blocked by a hook.')
  await page.press('Discard it')
  expect(page.stored()).toBe('typed after')
  expect(root.textContent).toBe('')
  page.unbind()
})

it('a refused message without a reason is offered as before', async () => {
  const page = await refusedWhileTyping('offer-only')
  expect(root.querySelector('[role="alert"] > span')!.textContent).toBe(OFFER)
  page.unbind()
})

const notice = () => root.querySelector('[role="alert"] > span')!.textContent
const buttons = () => [...root.querySelectorAll('button')].map(button => button.textContent)
const save = (id: string, text: string) => act(async () => {
  writeDraft(draftOwner(id), { text, attachments: [] })
  for (let i = 0; i < 8; i++) await Promise.resolve()
})
/** The refused message went into the empty input, and its reason was told. */
async function refusedIntoInput(id: string) {
  f.invoke.mockImplementation(async (channel: string, _id: string, base: number, value: { text: string }) =>
    channel === 'workspace:draft:update' ? { accepted: true, state: { revision: base + 1, value: { text: value.text, attachments: [] } } } : { revision: 1, value: { text: '', attachments: [] } })
  connectDrafts()
  activeTabId.value = id
  const unbind = bindOwnedDraft(id, () => {})
  act(() => render(<DraftNotice problemsOnly />, root))
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
  const refused = { text: 'the refused message', attachments: [] }
  act(() => f.listeners.get('workspace:draft:state')!(id, { revision: 2, value: refused, returned: refused }))
  act(() => f.listeners.get('workspace:draft:notice')!(id, 'Blocked by a hook.'))
  return unbind
}

it('a notice says that the message is back in the input only while it is there', async () => {
  const unbind = await refusedIntoInput('back-in-input')
  expect(notice()).toBe('Blocked by a hook.Your message is back in the input.')
  await save('back-in-input', 'the refused message, edited behind it')
  expect(notice()).toBe('Blocked by a hook.Your message is back in the input.')
  await save('back-in-input', 'something else')
  expect(notice()).toBe('Blocked by a hook.')
  expect(buttons()).toEqual(['Dismiss'])
  unbind()
})

it('the reason stands beside a draft changed in another page, and one choice settles both', async () => {
  const unbind = await refusedIntoInput('reason-and-conflict')
  const other = { revision: 3, value: { text: 'other page', attachments: [] } }
  f.invoke.mockResolvedValue({ accepted: false, state: other })
  await save('reason-and-conflict', 'mine')
  expect(notice()).toBe('Blocked by a hook.Draft changed in another page. Your local text is still here.')
  expect(buttons()).toEqual(['Use workspace draft', 'Keep this draft'])
  act(() => root.querySelectorAll('button')[0]!.click())
  expect(root.textContent).toBe('')
  unbind()
})

it('the reason does not hide that the draft is not saved', async () => {
  const unbind = await refusedIntoInput('reason-and-unsaved')
  f.invoke.mockRejectedValue(new Error('disk full'))
  await save('reason-and-unsaved', 'mine')
  expect(notice()).toBe('Blocked by a hook.Draft could not be saved: disk full. It will be tried again. Keep this page open.')
  expect(buttons()).toEqual(['Try now'])
  unbind()
})
