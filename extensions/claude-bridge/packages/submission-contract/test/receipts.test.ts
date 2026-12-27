// The package's own matcher against its shared receipt cases, without any
// application: each application test feeds the same cases through its view.
// A batch is what one transcript read returns (a replay repeats rows); the
// rows already claimed stay claimed across batches.
import { expect, it } from 'vitest'
import { matchReceiptsToTranscript, confirmedReceiptIds, matchSubmissionQueue, queueRowIdentity } from '@kamin/bridge-submissions'
import { receiptCases } from '@kamin/bridge-submissions/fixtures'

for (const scenario of receiptCases)
  it(`receipt case: ${scenario.name}`, () => {
    const consumed = new Set<string>()
    const confirmed = new Set<string>()
    for (const batch of scenario.batches) {
      const waiting = scenario.items.filter((item) => !confirmed.has(item.id))
      for (const { item, entry } of matchSubmissionQueue(waiting, batch.entries, consumed)) {
        confirmed.add(item.id)
        const identity = queueRowIdentity(entry)
        if (identity) consumed.add(identity)
      }
      expect([...confirmed].sort()).toEqual([...batch.confirmed].sort())
    }
  })

it('confirms by its row a message with a picture given to a running turn', () => {
  const said = receiptCases.find(({ name }) => name.startsWith('words with a picture'))!.batches[0]!.entries
  expect([...confirmedReceiptIds(said, [{ id: 'one', uuid: 'said' }])]).toEqual(['one'])
})

it.each(['host', 'view'] as const)('requires the submission identity before %s settles a network attempt', owner => {
  const receipt = { id: 'a', text: 'continue', state: 'uncertain' as const, requireSubmissionId: true, createdAt: 1 }
  const row = { type: 'user', message: { content: 'continue' }, uuid: 'other' }
  const own = { ...row, submissionId: 'a', uuid: 'mine' }
  const match = (entries: (typeof row)[]) => matchReceiptsToTranscript([receipt], entries, new Set(), owner)
  expect(match([row])).toEqual([])
  expect(match([row, own])).toEqual([{ id: 'a', entry: own }])
})
