import { describe, expect, it } from 'vitest'
import {
  COMPACTION_MESSAGE_START,
  COMPACTION_MESSAGE_TASK,
  COMPACTION_SYSTEM_PROMPT,
  CompactionRequestScanner,
  isCompactionRequestBody,
} from './compaction-request'

const chat = [
  { role: 'user', content: 'hi' },
  { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
]
const system = [{ type: 'text', text: 'You are Claude Code.' }]
// The start of the real message, captured from CLI 2.1.354.
const prompt = `${COMPACTION_MESSAGE_START}\n\n- Do NOT use Read, Bash, Grep.\n\n${COMPACTION_MESSAGE_TASK}e conversation so far.`
const body = (messages: unknown[], sys: unknown = system) =>
  JSON.stringify({ model: 'm', messages, system: sys, tools: [{ name: 'Bash' }], stream: true })

/** The streamed scan, one body in chunks of every given size. */
async function streamed(text: string, size: number): Promise<boolean> {
  const scan = new CompactionRequestScanner()
  scan.resume()
  const bytes = Buffer.from(text)
  for (let at = 0; at < bytes.length; at += size) scan.write(bytes.subarray(at, at + size))
  await new Promise<void>((done) => scan.end(done))
  return scan.matched
}

describe('compaction request', () => {
  const cases: Array<[string, string, boolean]> = [
    ['the last message asks for the summary', body([...chat, { role: 'user', content: prompt }]), true],
    ['the same in a text block', body([...chat, { role: 'user', content: [{ type: 'text', text: prompt }] }]), true],
    [
      'the same after tool results',
      body([
        ...chat,
        {
          role: 'user',
          content: [
            { type: 'tool_result', content: 'x' },
            { type: 'text', text: prompt },
          ],
        },
      ]),
      true,
    ],
    [
      'a separate request with its own system prompt',
      body(chat, [{ type: 'text', text: COMPACTION_SYSTEM_PROMPT }]),
      true,
    ],
    ['a normal turn', body([...chat, { role: 'user', content: 'go on' }]), false],
    ['a turn that quotes the prompt', body([...chat, { role: 'user', content: `Why "${prompt}"?` }]), false],
    [
      'a chat where the prompt is an earlier message',
      body([{ role: 'user', content: prompt }, chat[1], { role: 'user', content: 'go on' }]),
      false,
    ],
    [
      'another tool-free request',
      body([...chat, { role: 'user', content: `${COMPACTION_MESSAGE_START}\n\nName this chat.` }]),
      false,
    ],
  ]
  it.each(cases)('%s', async (_, text, expected) => {
    expect(isCompactionRequestBody(text)).toBe(expected)
    for (const size of [1, 7, 64, 100_000]) expect(await streamed(text, size)).toBe(expected)
  })
})
