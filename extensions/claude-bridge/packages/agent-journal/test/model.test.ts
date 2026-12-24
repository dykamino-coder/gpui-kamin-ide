import { expect, it } from 'vitest'
import { childJournalModel } from '@kamin/bridge-agent-journal/model'

it('reads the model an assistant row, a launch row or a meta file names', () => {
  expect(childJournalModel({ type: 'assistant', message: { model: 'claude-haiku-5-5' } })).toBe('claude-haiku-5-5')
  expect(childJournalModel({ type: 'system', subtype: 'session_started', model: 'gpt-6.3-astra' })).toBe(
    'gpt-6.3-astra',
  )
  expect(childJournalModel({ agentType: 'Explore', pickedEffortModel: 'claude-sonnet-5-5' })).toBe('claude-sonnet-5-5')
})

it('ignores placeholders, other shapes and unbounded names', () => {
  expect(childJournalModel({ type: 'assistant', message: { model: '<synthetic>' } })).toBeUndefined()
  expect(childJournalModel({ type: 'assistant', model: 'not-the-message-model' })).toBeUndefined()
  expect(childJournalModel(null)).toBeUndefined()
  expect(childJournalModel('model')).toBeUndefined()
  expect(childJournalModel({ model: 'm'.repeat(300) })).toHaveLength(128)
})
