import { describe, expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { mainPromptText, normalizePrompt, promptDisplayText } from '@kamin/bridge-submissions'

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

describe('promptDisplayText', () => {
  const upload = (name: string) => 'C:\\Temp\\bridge-upload-' + 'b'.repeat(64) + '\\payload\\' + name
  const folder = '/srv/kamin/chat-folders/0f6a2c1e-7b9d-4c3a-9e1f-2a4b6c8d0e1f/My folder'

  it('shows each attachment path the client appended as its name', () => {
    expect(promptDisplayText(`compare these\n${upload('a b.txt')}\n${folder}`)).toBe(
      'compare these\na b.txt\nMy folder',
    )
  })

  it('drops the paste wrapper, also an unpaired tag, and the hidden context', () => {
    expect(promptDisplayText('<pasted_content id="9">\nhello\n</pasted_content id="9">')).toBe('hello')
    expect(promptDisplayText('<pasted_content id="9"> hello')).toBe('hello')
    expect(
      promptDisplayText(
        'ask\n<!-- bridge-context hmac=' + 'c'.repeat(64) + ' length=3 -->\n<bridge-context>\nx\n</bridge-context>',
      ),
    ).toBe('ask')
  })

  it('keeps a path the person typed that is not an attachment', () => {
    expect(promptDisplayText('open C:\\work\\notes.txt\n/etc/hosts')).toBe('open C:\\work\\notes.txt\n/etc/hosts')
  })

  it('hides paste identifiers with an ordinary closing tag in titles and notifications', () => {
    expect(promptDisplayText('<pasted_content id="private-identifier">В6 Matrix</pasted_content>')).toBe('В6 Matrix')
    expect(promptDisplayText('<pasted_content id="private-identifier"></pasted_content>')).toBe('')
    expect(promptDisplayText('hello </pasted_content>')).toBe('hello')
  })
})
