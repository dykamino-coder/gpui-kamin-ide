// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ listeners: new Map<string, (...args: any[]) => void>(), invoke: vi.fn() }))
vi.mock('../../lib/bridge-transport', () => ({ invShown: f.invoke, sub: (name: string, fn: (...args: any[]) => void) => f.listeners.set(name, fn) }))
vi.mock('../../lib/webview-api', () => ({ vscodeApi: { getState: () => null, setState: vi.fn() } }))
import { connectDrafts, DraftNotice } from '../../browser/drafts'
import { bindOwnedDraft, draftOwner, writeDraft } from '../../lib/draft-owner'
import { keptRefusals } from '../../signals/kept-refusals'
import { receiveSubmission } from '../../signals/submissions'
import { activeTabId } from '../../signals/tabs'
import { KeptRefusalNotice } from './KeptRefusalNotice'

// A message was refused while the person typed on. Where it waits depends on a
// race: in this page when the host had not saved the typed text yet, in the
// host when it had. The person sees one card with one pair of buttons.
let tab = ''
let tabs = 0
const REASON = 'Not sent: a hook blocked it. Refused by the test hook.'
const refused = { text: 'the refused\nmessage', attachments: [{ path: 'C:/synthetic/shot.png', name: 'shot.png', ext: 'png' }] }
const settle = vi.fn(async () => 'done')
const root = document.createElement('div')
const settled = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
let unbind = () => {}
let input = ''

let state: { revision: number; value: typeof refused | { text: string; attachments: [] } }
beforeEach(async () => {
  settle.mockClear()
  tab = `returned-card-${++tabs}`
  keptRefusals.value = new Map()
  activeTabId.value = tab
  state = { revision: 1, value: { text: '', attachments: [] } }
  f.invoke.mockImplementation(async (channel: string, _id: string, base: number, value: typeof refused) => {
    if (channel !== 'workspace:draft:update') return state
    const accepted = base === state.revision
    if (accepted) state = { revision: base + 1, value }
    return { accepted, state }
  })
  connectDrafts()
  unbind = bindOwnedDraft(tab, (value) => { input = value.text })
  act(() => render(<>
    <DraftNotice problemsOnly />
    <KeptRefusalNotice bridge={{ resolveKeptRefusal: settle } as never} tabId={tab} input={() => input} />
  </>, root))
  await settled()
})
afterEach(() => { unbind(); act(() => render(null, root)) })

async function heldByThePage() {
  state = { revision: 2, value: refused }
  act(() => writeDraft(draftOwner(tab), { text: 'typed after', attachments: [] }))
  act(() => f.listeners.get('workspace:draft:state')!(tab, { ...state, returned: refused }))
  act(() => f.listeners.get('workspace:draft:notice')!(tab, REASON))
  await settled()
}
async function heldByTheHost() {
  act(() => receiveSubmission(tab, { id: 'm1', state: 'cancelled', rejected: true, warning: REASON,
    kept: { bytes: 19, preview: refused.text, files: 1 } }))
  await settled()
}
const cards = () => [...root.querySelectorAll('[role="alert"]')]
const press = async (label: string) => {
  act(() => [...root.querySelectorAll('button')].find((button) => button.textContent === label)!.click())
  await settled()
}

it('is the same card with the same buttons wherever the message waits', async () => {
  await heldByTheHost()
  expect(cards()).toHaveLength(1)
  const host = cards()[0]!.outerHTML
  act(() => { keptRefusals.value = new Map() })
  await heldByThePage()
  expect(cards()).toHaveLength(1)
  expect(cards()[0]!.outerHTML).toBe(host)
  expect(cards()[0]!.textContent).toBe(`${REASON}Your message was not sent: the refused message (1 attached file). ` +
    'What you typed after it stays in the input.Put it back in frontDiscard it')
})

it.each([['Put it back in front', 'restore'], ['Discard it', 'discard']])('%s settles a message the host holds', async (label, action) => {
  await heldByTheHost()
  await press(label)
  expect(settle).toHaveBeenCalledExactlyOnceWith(tab, 'm1', action)
  expect(cards()).toEqual([])
})

it.each([['Put it back in front', 'the refused\nmessage\ntyped after'], ['Discard it', 'typed after']])(
  '%s settles a message this page holds', async (label, text) => {
    await heldByThePage()
    await press(label)
    expect(input).toBe(text)
    expect(cards()).toEqual([])
  })

it('a host that names no preview still gets the card', async () => {
  act(() => receiveSubmission(tab, { id: 'm1', state: 'cancelled', rejected: true, kept: { bytes: 19 } }))
  await settled()
  expect(cards()[0]!.querySelector('span')!.textContent).toBe('Your message was not sent. What you typed after it stays in the input.')
})
