// What the server said of a message before it stopped, then another session answers.
import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import { expect, it, vi } from 'vitest'
import { SubmissionLedger } from '../session/handoff.js'

function sent(...receipts: Partial<SubmissionUpdate>[]) {
  const shown: SubmissionUpdate[] = []
  const ledger = new SubmissionLedger((update) => shown.push(update))
  const send = vi.fn()
  ledger.remember('m', 'and the tests', { text: 'and the tests', attachments: [] })
  for (const receipt of receipts) ledger.receive({ id: 'm', ...receipt } as SubmissionUpdate)
  return { ledger, shown, send }
}

it.each(['queued', 'sending', 'native', 'uncertain'] as const)(
  'a message last seen as %s waits for the user, who may send it again',
  (state) => {
    const { ledger, shown, send } = sent({ state, actions: state === 'uncertain' ? ['dismiss'] : [] })
    ledger.reattached(false, send)
    ledger.resume(send)
    expect(send).not.toHaveBeenCalled()
    expect(shown.at(-1)).toMatchObject({ id: 'm', state: 'uncertain', retryable: true, actions: ['push', 'cancel'] })
    ledger.action('m', 'push', true, send)
    expect(send.mock.calls).toEqual([['and the tests', 'm', { text: 'and the tests', attachments: [] }]])
  },
)

it('the same session keeps its own word, and a message in the transcript is not offered again', () => {
  const same = sent({ state: 'native' })
  same.ledger.reattached(true, same.send)
  const stored = sent({ state: 'uncertain', uuid: 'row' })
  stored.ledger.reattached(false, stored.send)
  const read = sent({ state: 'native' }, { state: 'read' })
  read.ledger.reattached(false, read.send)
  for (const { shown, send } of [same, stored, read]) {
    expect(shown).toEqual([])
    expect(send).not.toHaveBeenCalled()
  }
})
