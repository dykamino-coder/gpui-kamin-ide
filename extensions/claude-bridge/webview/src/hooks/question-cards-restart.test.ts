import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

// What was entered in a question card outlives the page (INC-2026-0387).

vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => unknown) => { fn() } }))
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
vi.mock('../lib/webview-api', () => ({ sendToWorkspaceHost: vi.fn(), vscodeApi: { postMessage: vi.fn() } }))

type Store = Record<string, string>
beforeEach(() => {
  vi.stubGlobal('localStorage', Object.create({
    getItem(this: Store, key: string) { return this[key] ?? null },
    setItem(this: Store, key: string, value: string) { this[key] = value },
    removeItem(this: Store, key: string) { delete this[key] },
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

/** A page that has just been opened: nothing in memory, the same storage. */
async function page(panel: 'chat' | 'agents' = 'chat') {
  vi.resetModules()
  const { useBridgeListeners } = await import('./useBridgeListeners')
  const widgets = await import('../signals/widgets')
  const { choiceDraft, formDraft } = await import('../components/widgets/question-draft')
  const { draftOwner, draftValue } = await import('../lib/draft-owner')
  const { tabs } = await import('../signals/tabs')
  tabs.value = [{ id: 'a' }] as typeof tabs.value
  const on: Record<string, (...args: any[]) => void> = {}
  useBridgeListeners(new Proxy({}, { get: (_, name: string) => name.startsWith('on')
    ? (callback: (...args: any[]) => void) => { on[name] = callback; return () => {} }
    : () => Promise.resolve(name === 'listTabs' ? [] : null) }) as KaminBridgeApi, { current: new Map() }, { value: false }, panel)
  const card = () => widgets.activeWidgets.value[0]!.data
  return { on, widgets, tabs, card, choice: () => choiceDraft(card(), 1), form: () => formDraft(card()), input: () => draftValue(draftOwner('a')).text }
}
const typed = (text: string) => [{ selected: null, picked: [], text }]
const question = { requestId: 'q', question: 'Which one?', options: ['x', 'y'] }

it('a page that starts again has what was typed into its card, and not into another one', async () => {
  const before = await page()
  before.on.onAskUserQuestion!('a', question)
  before.choice().answers.value = typed('my own words')

  const after = await page()
  after.on.onAskUserQuestion!('a', question)
  expect(after.choice().answers.value).toEqual(typed('my own words'))

  const other = await page()
  other.on.onAskUserQuestion!('a', { ...question, question: 'Another one?' })
  expect(other.choice().answers.value).toEqual(typed(''))
})

it('a plan or a question of the server keeps its answer, a form of a connector is never written down', async () => {
  const before = await page()
  before.on.onElicitationRequest!('a', { requestId: 'e', toolName: 'AskUserQuestion', message: '?' })
  before.form().simpleResponse.value = 'half an answer'
  const after = await page()
  after.on.onElicitationRequest!('a', { requestId: 'e', toolName: 'AskUserQuestion', message: '?' })
  expect(after.form().simpleResponse.value).toBe('half an answer')
  after.on.onElicitationResolved!('a', { requestId: 'e' })
  expect(Object.keys(localStorage)).toEqual([])

  after.on.onElicitationRequest!('a', { requestId: 'c', toolName: 'x', message: 'Key?', connector: { message: 'Key?' } })
  after.form().fieldValues.value = { key: 'a secret' }
  expect(Object.keys(localStorage)).toEqual([])
})

it('a card that went while no page was there gives its words to the input, once', async () => {
  const before = await page()
  before.on.onAskUserQuestion!('a', question)
  before.choice().answers.value = typed('not to be lost')

  const list = await page('agents')
  list.on.onQuestionsStanding!([])
  expect(Object.keys(localStorage), 'a page that draws no cards leaves them alone').toHaveLength(1)

  const after = await page()
  after.tabs.value = []
  after.on.onQuestionsStanding!([])
  expect(after.input(), 'the chat is not open here').toBe('')
  after.tabs.value = [{ id: 'a' }] as typeof after.tabs.value
  after.on.onQuestionsStanding!([])
  after.on.onQuestionsStanding!([])
  expect(after.input()).toBe('not to be lost')
  expect(Object.keys(localStorage)).toEqual([])
})

it('an answer that was sent is no draft, until it comes back undelivered', async () => {
  const before = await page()
  before.on.onAskUserQuestion!('a', question)
  before.choice().answers.value = typed('the answer')
  before.widgets.markAnswered('a', 'askUser', 'q')

  const after = await page()
  after.on.onQuestionsStanding!([])
  expect(after.input()).toBe('')
  after.on.onAskUserQuestion!('a', question)
  expect(after.choice().answers.value).toEqual(typed('the answer'))
  after.on.onAskUserResolved!('a', { requestId: 'q' })
})

it('a card this page has not drawn yet gives back what is written down for it', async () => {
  const before = await page()
  before.on.onAskUserQuestion!('a', question)
  before.choice().answers.value = typed('typed before the restart')
  const after = await page()
  after.on.onAskUserQuestion!('a', question)
  after.on.onAskUserResolved!('a', { requestId: 'q' })
  expect(after.input()).toBe('typed before the restart')
})

it('a receipt missed for longer than the page waits for it does not make the answer a draft again', async () => {
  vi.useFakeTimers()
  try {
    const p = await page()
    const answered = async () => {
      p.on.onAskUserQuestion!('a', question)
      p.choice().answers.value = typed('the answer')
      p.widgets.markAnswered('a', 'askUser', 'q')
      const stop = p.widgets.watchReceipts()
      await vi.advanceTimersByTimeAsync(30_100)
      stop?.()
      expect(p.widgets.activeWidgets.value[0]!.resolved).toBe(false)
    }
    await answered()
    p.on.onQuestionsStanding!([])
    expect(p.input()).toBe('')

    await answered()
    p.choice().answers.value = typed('another answer')
    p.on.onQuestionsStanding!([])
    expect(p.input()).toBe('another answer')
  } finally { vi.useRealTimers() }
})
