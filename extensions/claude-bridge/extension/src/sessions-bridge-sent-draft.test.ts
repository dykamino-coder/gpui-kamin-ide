import { cfg, dir, emptyDisk, handlers, startProgram, type } from './draft-starts.test-support'
import { k } from './fake-program.test-support'
import { beforeEach, expect, it, vi } from 'vitest'
import type { NativeDrafts } from '@kamin/bridge-host/main/ipc/drafts'
import { NativeSubmissions } from '@kamin/bridge-host/main/native-submissions'
import { acceptSent, bindSentDrafts } from '@kamin/bridge-host/main/sent-draft'

// An accepted message and the draft it was sent from are one fact: after a
// stop at any point the input never holds a message that is already on its way
// (a second Enter would send it twice), and the message is filed once.

/** One start with the message ledger over the same disk. */
function start() {
  let submissions!: NativeSubmissions
  const { tm, drafts } = startProgram({ beforeChats: (drafts) => {
    submissions = new NativeSubmissions({
      storageDir: () => dir,
      config: () => cfg,
      publish: vi.fn(),
      entries: () => [],
      chat: (tabId) => drafts.chat(tabId),
    })
    bindSentDrafts(submissions, drafts)
  } })
  return { tab: tm.getActiveTabId()!, drafts, submissions }
}
/** Waits while the draft of an accepted message is being cleared. */
const draft = async (tab: string) => (await handlers.get('workspace:draft:get')!({}, tab) as { value: { text: string } }).value.text
const filed = (s: NativeSubmissions, id: string) =>
  s.snapshot().filter((frame) => frame.channel === 'session:submission' && (frame.args as Array<{ id?: string } | undefined> | undefined)?.[1]?.id === id).length

beforeEach(() => { k.sessions.length = 1 })

it('accepting a message clears its draft at once; a stop before any draft frame leaves the input empty', async () => {
  const first = start()
  await type(first.tab, 'send me once')
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, 'send me once', 'sub-1'])).toBe(true)
  // No draft frame from the page: the host cleared it with the acceptance.
  expect(await draft(first.tab)).toBe('')
  const second = start()
  expect(await draft(second.tab)).toBe('')
  expect(filed(second.submissions, 'sub-1')).toBe(1)
  // The page's replayed frame is the same message: filed once, not sent again.
  expect(await acceptSent(second.submissions, second.drafts, 'pty-submit-text', [second.tab, 'send me once', 'sub-1'])).toBe(false)
})

it('a stop between the ledger write and the draft clear: on restore the ledger wins', async () => {
  const first = start()
  await type(first.tab, 'written, not cleared')
  // The ledger reaches disk; the process stops before the draft is cleared.
  const stopped: Pick<NativeDrafts, 'sentFrom' | 'clearSent'> = { sentFrom: first.drafts.sentFrom, clearSent: () => new Promise<void>(() => {}) }
  expect(await acceptSent(first.submissions, stopped, 'pty-submit-text', [first.tab, 'written, not cleared', 'sub-2'])).toBe(true)
  expect(await draft(first.tab)).toBe('written, not cleared')
  const second = start()
  expect(await draft(second.tab)).toBe('')
  expect(filed(second.submissions, 'sub-2')).toBe(1)
})

it('the user\'s next text stays: only the very draft the message was sent from is cleared', async () => {
  const first = start()
  await type(first.tab, 'same words')
  const stopped: Pick<NativeDrafts, 'sentFrom' | 'clearSent'> = { sentFrom: first.drafts.sentFrom, clearSent: () => {} }
  expect(await acceptSent(first.submissions, stopped, 'pty-submit-text', [first.tab, 'same words', 'sub-3'])).toBe(true)
  await type(first.tab, 'next thought')
  await type(first.tab, 'same words') // typed again on purpose: a newer revision
  expect(await draft(start().tab)).toBe('same words')
})

it('a message composed with editor context or attachments clears the draft it came from', async () => {
  const first = start()
  const attachments = [{ path: 'C:/synthetic/shot.png', name: 'shot.png', ext: 'png' }]
  const { revision } = handlers.get('workspace:draft:get')!({}, first.tab) as { revision: number }
  await handlers.get('workspace:draft:update')!({}, first.tab, revision, { text: 'look', attachments })
  const message = 'look\nC:/synthetic/shot.png'
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, message, 'sub-4', { text: 'look', attachments }])).toBe(true)
  expect(await draft(first.tab)).toBe('')
})

it('a send before the page saved its text: that save is cleared when it lands, and a stop then leaves the input empty', async () => {
  const first = start()
  await type(first.tab, 'half typ')
  const { revision } = handlers.get('workspace:draft:get')!({}, first.tab) as { revision: number }
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, 'half typed and sent', 'sub-6'])).toBe(true)
  expect(await draft(first.tab)).toBe('half typ')
  // The page's save of the whole text was on its way: it lands after the send.
  expect(await handlers.get('workspace:draft:update')!({}, first.tab, revision, { text: 'half typed and sent', attachments: [] }))
    .toMatchObject({ accepted: true, state: { value: { text: '' } } })
  expect(await draft(start().tab)).toBe('')
})

it('after such a send, the user\'s next text is kept', async () => {
  const first = start()
  await type(first.tab, 'draft before')
  const { revision } = handlers.get('workspace:draft:get')!({}, first.tab) as { revision: number }
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, 'sent from elsewhere', 'sub-7'])).toBe(true)
  await handlers.get('workspace:draft:update')!({}, first.tab, revision, { text: 'something else', attachments: [] })
  expect(await draft(first.tab)).toBe('something else')
})

it('a queued message given back to the input right after its send stays there (Escape, dismissal, refusal)', async () => {
  const back = [
    (s: ReturnType<typeof start>) => acceptSent(s.submissions, s.drafts, 'session:escape', [s.tab]),
    (s: ReturnType<typeof start>) => s.drafts.forgetSent(s.tab),
    (s: ReturnType<typeof start>) => s.drafts.observe({ kind: 'event', channel: 'session:submission',
      args: [s.tab, { id: 'sub-8', state: 'cancelled', rejected: true }] } as never),
  ]
  for (const giveBack of back) {
    const first = start()
    const { revision } = handlers.get('workspace:draft:get')!({}, first.tab) as { revision: number }
    expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, 'queued then taken back', 'sub-8'])).toBe(true)
    await giveBack(first)
    // The page puts the text back and saves it on the store it last saw.
    expect(await handlers.get('workspace:draft:update')!({}, first.tab, revision, { text: 'queued then taken back', attachments: [] }))
      .toMatchObject({ accepted: true, state: { value: { text: 'queued then taken back' } } })
    expect(await draft(start().tab)).toBe('queued then taken back')
    emptyDisk()
  }
})

it('a message that is not the draft (typed elsewhere, a different text) leaves the draft alone', async () => {
  const first = start()
  await type(first.tab, 'unrelated draft')
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, '/rename', 'sub-5'])).toBe(true)
  expect(await draft(first.tab)).toBe('unrelated draft')
  expect(await draft(start().tab)).toBe('unrelated draft')
})
it('Escape saves original drafts before dismissal, once even with two views and a failed first save', async () => {
  const { tab, drafts, submissions } = start()
  const attachment = { path: 'C:/shots/one.png', name: 'one.png', ext: 'png' }
  for (const id of ['one', 'two']) {
    const source = { text: id, attachments: [attachment] }
    await acceptSent(submissions, drafts, 'pty-submit-text', [tab, id + '\n' + attachment.path, id, source])
    submissions.observe({ kind: 'event', channel: 'session:submission', args: [tab, { id, state: 'fallback' }] })
    expect(submissions.submissionDraft(tab, id)).toEqual(source)
  }
  await type(tab, 'next')
  const escape = (store: NativeDrafts) => acceptSent(submissions, store, 'session:escape', [tab, ['one', 'two', 'one'], 'restore'])
  expect(await escape({ ...drafts, returnQueue: () => false })).toBe(true)
  expect(await draft(tab)).toBe('next')
  expect(submissions.submissionDraft(tab, 'one', true)).toBeDefined()
  expect(await escape(drafts)).toBe(true)
  expect(await escape(drafts)).toBe(true)
  expect(submissions.submissionDraft(tab, 'one', true)).toBeUndefined()
  expect(handlers.get('workspace:draft:get')!({}, tab)).toMatchObject({
    value: { text: 'one\ntwo\nnext', attachments: [attachment] },
  })
  await submissions.flush()
})
