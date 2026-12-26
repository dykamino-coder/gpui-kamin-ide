import { afterEach, expect, it } from 'vitest'
import { CodexInput } from './codex-input'
import type { CodexSessionBinding } from './codex-session-binding'
import { forgetModelNotes, pendingModelNotes } from './model-notes'

const id = 'unsent'
afterEach(() => forgetModelNotes(id))

it('keeps for the next message a text that has no client to go back to', async () => {
  // A hook or a monitor sends without a submission id; here the thread cannot take it.
  const chat = { session: { id }, turnRuns: false, thread: {}, navigation: { blocked: true } }
  const input = new CodexInput(chat as unknown as CodexSessionBinding)
  input.submit('The build is red.')
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(pendingModelNotes(id)).toEqual(['The build is red.'])
  input.held.close()
})
