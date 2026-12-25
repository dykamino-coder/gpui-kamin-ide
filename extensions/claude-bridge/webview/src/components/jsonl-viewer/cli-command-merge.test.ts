// A CLI local command (/model, /context, …) is one block: its echo and its
// output. Live 1.0.164: a message sent right after Bridge switched the model was
// merged into the "/model" bubble, which draws only the command tags, so the
// message vanished from the chat. The echo itself rendered as a USER message.
import { describe, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { isCommandAnswer } from './cli-command-merge'
import { foldTurnSteps } from './turn-steps'
import { mergeConsecutiveCliEntries } from './utils'
import { stripBridgeContext } from '../../utils/bridge-context'

const at = (s: number) => new Date(Date.UTC(2026, 11, 9, 1, 35, s)).toISOString()
const user = (uuid: string, content: string, s: number, extra: Record<string, unknown> = {}): JsonlEntryData =>
  ({ type: 'user', uuid, timestamp: at(s), message: { role: 'user', content }, ...extra }) as unknown as JsonlEntryData

const command = user('c1', '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>claude-sonnet-5-5</command-args>', 25, { promptId: 'p-model' })
const stdout = user('c2', '<local-command-stdout>Set model to Sonnet 5.5</local-command-stdout>', 25, { promptId: 'p-model' })

const textOf = (e: JsonlEntryData): string => {
  const c = (e as { content?: unknown; message?: { content?: unknown } }).message?.content ?? (e as { content?: unknown }).content
  return typeof c === 'string' ? c : ''
}

describe('CLI command rows in the chat', () => {
  it('keeps a message that follows a command within two seconds as its own bubble', () => {
    const message = user('m1', 'LIVE-164 item1c: reply with one word: beta', 26, { promptId: 'p-user' })
    const out = mergeConsecutiveCliEntries([command, stdout, message])
    const own = out.find((e) => (e as { uuid?: string }).uuid === 'm1')
    expect(own?.type).toBe('user')
    expect(textOf(own!)).toContain('reply with one word: beta')
    expect(out.filter((e) => textOf(e).includes('beta'))).toHaveLength(1)
  })

  it('keeps a message apart even without prompt ids (older CLI rows)', () => {
    const plain = (e: JsonlEntryData) => ({ ...e, promptId: undefined }) as JsonlEntryData
    const message = user('m1', 'next message', 26)
    const out = mergeConsecutiveCliEntries([plain(command), plain(stdout), message])
    expect(out.map((e) => (e as { uuid?: string }).uuid)).toContain('m1')
  })

  it('shows a local command with its output as one system line, not a user message', () => {
    const out = mergeConsecutiveCliEntries([command, stdout])
    expect(out).toHaveLength(1)
    expect(out[0]!.type).toBe('system')
    expect(textOf(out[0]!)).toContain('/model')
    expect(textOf(out[0]!)).toContain('Set model to Sonnet 5.5')
  })

  const ran = (name: string, output: string) => mergeConsecutiveCliEntries([
    user('r1', `<command-name>${name}</command-name>\n<command-args></command-args>`, 25, { promptId: 'p' }),
    user('r2', `<local-command-stdout>${output}</local-command-stdout>`, 25, { promptId: 'p' }),
  ])[0]!

  it('keeps the answer of a command in view, out of the folded steps', () => {
    const failed = ran('/resume', 'Session \u001b[1mno-such-chat\u001b[22m was not found.')
    const step = { type: 'assistant', uuid: 'a1', timestamp: at(26), message: { content: [{ type: 'tool_use', id: 't', name: 'Read' }] } } as unknown as JsonlEntryData
    const { rows } = foldTurnSteps([user('q', 'Hello', 20), step, failed, { ...step, uuid: 'a2' } as JsonlEntryData], { working: false })
    expect(rows.map((row) => row.type)).toEqual(['user', 'turn_steps', 'system', 'turn_steps'])
  })

  it('leaves out what the reader did not ask or already sees', () => {
    expect(isCommandAnswer(ran('/context', '\u001b[1mContext usage\u001b[22m'))).toBe(true)
    for (const [name, output] of [['/clear', ''], ['/reload-skills', 'Reloaded skills: 45 skills available'], ['/compact', 'Compacted (ctrl+o to see full summary)']])
      expect(isCommandAnswer(ran(name!, output!)), name).toBe(false)
    expect(isCommandAnswer(ran('/compact', 'Not enough messages to compact.'))).toBe(true)
  })

  it('shows the text the CLI stored as pasted content', () => {
    const row = user(
      'm2',
      '\n\n<pasted_content id="9459">\nLIVE-164 item1c: reply with one word: beta\n\n<!-- bridge-context hmac=' +
        'a'.repeat(64) +
        ' length=10 -->\n<bridge-context>\n[note]\n</bridge-context>\n</pasted_content id="9459">\n',
      26,
    )
    stripBridgeContext(row)
    expect(textOf(row)).toBe('LIVE-164 item1c: reply with one word: beta')
  })
})
