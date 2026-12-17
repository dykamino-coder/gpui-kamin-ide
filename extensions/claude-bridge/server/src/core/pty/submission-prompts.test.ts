import { describe, expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { mainPromptText, normalizePrompt } from '@kamin/bridge-submissions'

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
    const stored = mainPromptText(
      row('\n\n<pasted_content id="9459">\nLIVE-164 item1c: reply with one word: beta\n</pasted_content id="9459">\n'),
    )
    expect(normalizePrompt(stored!)).toBe('LIVE-164 item1c: reply with one word: beta')
  })

  it('does not settle a different message with the same long beginning or a quotation', () => {
    const text = 'repeat '.repeat(45) + 'first'
    expect(normalizePrompt(mainPromptText(row(text + ' change'))!)).not.toBe(normalizePrompt(text))
    expect(normalizePrompt(mainPromptText(row('quoted: ' + text))!)).not.toBe(normalizePrompt(text))
  })

  it('leaves text without the wrapper as typed', () => {
    expect(normalizePrompt(mainPromptText(row('a  <pasted_content> b'))!)).toBe('a <pasted_content> b')
  })
})
