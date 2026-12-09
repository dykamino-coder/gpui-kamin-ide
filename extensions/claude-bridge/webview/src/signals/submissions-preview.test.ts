import { beforeEach, expect, it } from 'vitest'
import { forgetSubmissions, optimisticSubmission, receiveSubmission, submissions } from './submissions'

// Hosts send pages receipts without the message text (receiptForView). The
// page that sent the message keeps its own text; another page shows a preview.

beforeEach(() => forgetSubmissions('tab'))

const item = (id: string) => submissions.value.get('tab')?.find((row) => row.id === id)

it('keeps the sender its full text when a receipt carries only a preview', () => {
  const text = 'line\n'.repeat(1_000_000)
  const id = optimisticSubmission('tab', text)
  receiveSubmission('tab', { id, preview: text.slice(0, 4096), state: 'sending' })
  expect(item(id)?.text).toBe(text)
  expect(item(id)?.state).toBe('sending')
  expect('preview' in (item(id) ?? {})).toBe(false)
})

it('shows the preview in a page that never had the message', () => {
  receiveSubmission('tab', { id: 'other', preview: 'first part', state: 'queued' })
  expect(item('other')?.text).toBe('first part')
  expect(item('other')?.truncated).toBeUndefined()
})

it('marks a row whose preview is only the start, so its edit asks the host for the whole', () => {
  receiveSubmission('tab', { id: 'long', preview: 'x'.repeat(4096), truncated: true, state: 'queued' })
  expect(item('long')?.truncated).toBe(true)
  const text = 'mine\n'.repeat(10_000)
  const id = optimisticSubmission('tab', text)
  receiveSubmission('tab', { id, preview: text.slice(0, 4096), truncated: true, state: 'queued' })
  expect(item(id)?.text).toBe(text)
  expect(item(id)?.truncated).toBeUndefined()
})
