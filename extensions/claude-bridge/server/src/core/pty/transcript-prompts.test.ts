import { describe, expect, it } from 'vitest'
import type { JsonlEntry } from '../../shared/jsonl-types'
import { normalizePrompt, promptRow, storesPrompt } from './transcript-prompts'

const row = (content: string) =>
  ({
    type: 'user',
    uuid: 'u1',
    timestamp: '2026-12-09T01:35:26.467Z',
    message: { role: 'user', content },
  }) as unknown as JsonlEntry

describe('stored prompts', () => {
  it('reads the text of a prompt the CLI stored as pasted content', () => {
    // Live 1.0.164: a message sent right after a model switch was stored this way.
    const stored = promptRow(
      row('\n\n<pasted_content id="9459">\nLIVE-164 item1c: reply with one word: beta\n</pasted_content id="9459">\n'),
    )
    expect(stored?.text).toBe('LIVE-164 item1c: reply with one word: beta')
    expect(storesPrompt(stored!, normalizePrompt('LIVE-164 item1c: reply with one word: beta'))).toBe(true)
  })

  it('does not settle a different message with the same long beginning or a quotation', () => {
    const text = 'repeat '.repeat(45) + 'first'
    expect(storesPrompt(promptRow(row(text + ' change'))!, normalizePrompt(text))).toBe(false)
    expect(storesPrompt(promptRow(row('quoted: ' + text))!, normalizePrompt(text))).toBe(false)
  })

  it('leaves text without the wrapper as typed', () => {
    expect(promptRow(row('a  <pasted_content> b'))?.text).toBe('a <pasted_content> b')
  })
})
